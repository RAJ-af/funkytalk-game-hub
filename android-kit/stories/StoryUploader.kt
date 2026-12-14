package com.funkytalk.app.ui.stories

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.Buffer
import okio.BufferedSink
import okio.source
import java.io.File
import kotlin.math.max

class StoryUploadException(val code: String, message: String? = null) : Exception(message ?: code)

/** A file that is ready to upload. For photos this is always a JPEG, so the hub never sees HEIC or odd mime types. */
class PreparedStory(val file: File, val type: String /* "image" | "video" */, val mime: String) {
    val size: Long get() = file.length()
    fun discard() { file.delete() }
}

/**
 * Photo/video story upload.
 * Flow (use your HubClient.hubCall for the two hub calls):
 *   val p = uploader.prepare(uri)                                              // compress / validate
 *   val r = hubCall("story:upload_url", mapOf("type" to p.type, "mime" to p.mime, "size" to p.size))
 *   uploader.put(p, r.putUrl, r.headers["Content-Type"] ?: p.mime) { progress -> ... }   // straight to the bucket
 *   hubCall("story:post", mapOf("id" to r.id, "caption" to caption))
 *   p.discard()
 */
class StoryUploader(private val context: Context, private val http: OkHttpClient = OkHttpClient()) {

    suspend fun prepare(uri: Uri): PreparedStory = withContext(Dispatchers.IO) {
        val cr = context.contentResolver
        val raw = (cr.getType(uri) ?: "").lowercase()
        val base = File(context.cacheDir, "story_${System.currentTimeMillis()}")
        if (raw.startsWith("video/")) {
            val mime = when (raw) {
                "video/mp4", "video/webm", "video/3gpp" -> raw
                "video/x-m4v" -> "video/mp4"
                else -> throw StoryUploadException("unsupported_format", raw)
            }
            val out = File(base.path + ".vid")
            cr.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } } ?: throw StoryUploadException("read_failed")
            if (out.length() > MAX_VIDEO) { out.delete(); throw StoryUploadException("too_large") }
            PreparedStory(out, "video", mime)
        } else {
            val bmp = try {
                ImageDecoder.decodeBitmap(ImageDecoder.createSource(cr, uri)) { dec, info, _ ->
                    val longest = max(info.size.width, info.size.height)
                    if (longest > MAX_SIDE) {
                        val s = MAX_SIDE.toFloat() / longest
                        dec.setTargetSize((info.size.width * s).toInt().coerceAtLeast(1), (info.size.height * s).toInt().coerceAtLeast(1))
                    }
                    dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                }
            } catch (e: Exception) { throw StoryUploadException("unsupported_format", e.message) }
            val out = File(base.path + ".jpg")
            out.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 80, it) }
            bmp.recycle()
            if (out.length() > MAX_IMAGE) { out.delete(); throw StoryUploadException("too_large") }
            PreparedStory(out, "image", "image/jpeg")
        }
    }

    /** PUT the file straight to the bucket with the exact Content-Type the hub signed. Throws StoryUploadException. */
    suspend fun put(prepared: PreparedStory, putUrl: String, contentType: String, onProgress: (Float) -> Unit) = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(putUrl).put(ProgressBody(prepared.file, contentType.toMediaType(), onProgress)).build()
        try {
            http.newCall(req).execute().use { r -> if (!r.isSuccessful) throw StoryUploadException("put_failed", "http ${r.code}") }
        } catch (e: StoryUploadException) { throw e } catch (e: Exception) { throw StoryUploadException("network", e.message) }
    }

    private class ProgressBody(val file: File, val type: okhttp3.MediaType, val onProgress: (Float) -> Unit) : RequestBody() {
        override fun contentType() = type
        override fun contentLength() = file.length()
        override fun writeTo(sink: BufferedSink) {
            file.source().use { src ->
                val buf = Buffer(); var done = 0L; val total = contentLength().coerceAtLeast(1)
                while (true) {
                    val n = src.read(buf, 8192); if (n == -1L) break
                    sink.write(buf, n); done += n; onProgress(done.toFloat() / total)
                }
            }
        }
    }

    companion object {
        const val MAX_SIDE = 1080
        const val MAX_IMAGE = 6L * 1024 * 1024
        const val MAX_VIDEO = 30L * 1024 * 1024
    }
}

/** Friendly copy for every code the uploader or the hub can return. Localize these strings. */
fun storyErrorMessage(code: String): String = when (code) {
    "unsupported_format", "bad_type" -> "That file type isn't supported. Use a JPG, PNG, WebP or MP4."
    "too_large" -> "That file is too big. Photos up to 6 MB, videos up to 30 MB."
    "too_many" -> "You already have 10 active stories. Delete one first."
    "daily_limit" -> "You've reached today's story limit."
    "media_not_configured" -> "Photo and video stories are coming soon."
    "put_failed", "network", "timeout", "upload_missing" -> "Upload didn't finish. Check your connection and try again."
    else -> "Couldn't post your story. Try again."
}
