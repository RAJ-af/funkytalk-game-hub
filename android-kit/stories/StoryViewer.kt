package com.funkytalk.app.ui.stories

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import kotlinx.coroutines.launch

/**
 * Full screen Instagram style viewer. Show it in a full-screen Dialog (usePlatformDefaultWidth = false) or a nav route.
 * Tap right = next, tap left = previous, hold = pause, swipe down = close, swipe sideways = next person.
 * Opens each person at their first unseen story. The reply field pauses playback while it has focus.
 */
@kotlin.OptIn(ExperimentalFoundationApi::class)
@Composable
fun StoryViewer(
    authors: List<StoryAuthor>,
    startAuthor: Int,
    myUid: String,
    onClose: () -> Unit,
    onSeen: (authorUid: String, itemId: String) -> Unit,
    onReact: (author: StoryAuthor, item: StoryItem, emoji: String) -> Unit,
    onReply: (author: StoryAuthor, item: StoryItem, text: String) -> Unit,
    onDelete: (item: StoryItem) -> Unit,
    onShowViewers: (item: StoryItem) -> Unit,
    onReport: (author: StoryAuthor, item: StoryItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (authors.isEmpty()) { LaunchedEffect(Unit) { onClose() }; return }
    BackHandler(onBack = onClose)
    val pager = rememberPagerState(initialPage = startAuthor.coerceIn(0, authors.lastIndex)) { authors.size }
    val scope = rememberCoroutineScope()
    HorizontalPager(state = pager, modifier = modifier.fillMaxSize().background(Color.Black)) { page ->
        AuthorPage(
            author = authors[page],
            active = pager.currentPage == page,
            myUid = myUid,
            onNextAuthor = { if (page < authors.lastIndex) scope.launch { pager.animateScrollToPage(page + 1) } else onClose() },
            onPrevAuthor = { if (page > 0) scope.launch { pager.animateScrollToPage(page - 1) } },
            onClose = onClose, onSeen = onSeen, onReact = onReact, onReply = onReply,
            onDelete = onDelete, onShowViewers = onShowViewers, onReport = onReport,
        )
    }
}

@Composable
private fun AuthorPage(
    author: StoryAuthor, active: Boolean, myUid: String,
    onNextAuthor: () -> Unit, onPrevAuthor: () -> Unit, onClose: () -> Unit,
    onSeen: (String, String) -> Unit, onReact: (StoryAuthor, StoryItem, String) -> Unit,
    onReply: (StoryAuthor, StoryItem, String) -> Unit, onDelete: (StoryItem) -> Unit,
    onShowViewers: (StoryItem) -> Unit, onReport: (StoryAuthor, StoryItem) -> Unit,
) {
    val list = author.items
    var index by remember(author.uid) { mutableIntStateOf(list.indexOfFirst { !it.seen }.let { if (it < 0) 0 else it }) }
    val item = list[index.coerceIn(0, list.lastIndex)]
    val isMine = author.uid == myUid
    var held by remember { mutableStateOf(false) }
    var typing by remember { mutableStateOf(false) }
    var menuOpen by remember { mutableStateOf(false) }
    var videoMs by remember(item.id) { mutableLongStateOf(0L) }
    val paused = held || typing || menuOpen || !active
    val progress = remember(item.id) { Animatable(0f) }
    val focus = LocalFocusManager.current

    fun next() { if (index < list.lastIndex) index++ else onNextAuthor() }
    fun prev() { if (index > 0) index-- else onPrevAuthor() }

    LaunchedEffect(item.id, active) { if (active) onSeen(author.uid, item.id) }

    val durationMs: Long = if (item.type == "video") (if (videoMs > 0) videoMs.coerceIn(2_000L, 30_000L) else 0L) else 5_000L
    LaunchedEffect(item.id, paused, durationMs) {
        if (paused || durationMs == 0L) return@LaunchedEffect
        val remaining = ((1f - progress.value) * durationMs).toInt().coerceAtLeast(1)
        progress.animateTo(1f, tween(remaining, easing = LinearEasing))
        next()
    }

    Box(Modifier.fillMaxSize()) {
        StoryContent(item, playVideo = active && !paused, onVideoDuration = { videoMs = it })

        Box(Modifier.fillMaxWidth().height(140.dp).background(Brush.verticalGradient(listOf(Color(0xB3000000), Color.Transparent))))
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(200.dp).background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xB3000000)))))

        var dragY by remember { mutableFloatStateOf(0f) }
        Box(
            Modifier.fillMaxSize()
                .pointerInput(item.id) {
                    detectTapGestures(
                        onPress = { held = true; tryAwaitRelease(); held = false },
                        onTap = { off -> if (off.x < size.width * 0.3f) prev() else next() },
                    )
                }
                .pointerInput(Unit) {
                    detectVerticalDragGestures(
                        onDragEnd = { if (dragY > 220f) onClose(); dragY = 0f },
                        onDragCancel = { dragY = 0f },
                    ) { _, dy -> dragY += dy }
                },
        )

        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                list.forEachIndexed { i, _ ->
                    Box(Modifier.weight(1f).height(3.dp).clip(RoundedCornerShape(2.dp)).background(Color(0x59FFFFFF))) {
                        val frac = when { i < index -> 1f; i == index -> progress.value; else -> 0f }
                        Box(Modifier.fillMaxHeight().fillMaxWidth(frac).background(Color.White))
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                val face = Modifier.size(34.dp).clip(CircleShape).background(StoryStyle.avatarFallback)
                if (author.avatarUrl != null) AsyncImage(author.avatarUrl, author.name, face, contentScale = ContentScale.Crop)
                else Box(face, contentAlignment = Alignment.Center) { Text(author.name.take(1).uppercase(), color = Color.White, fontSize = 14.sp) }
                Spacer(Modifier.width(8.dp))
                Column {
                    Text(if (isMine) "Your story" else author.name, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Text(timeAgo(item.ts), color = Color(0xCCFFFFFF), fontSize = 11.sp)
                }
                Spacer(Modifier.weight(1f))
                Box {
                    Icon(Icons.Rounded.MoreVert, "More", tint = Color.White, modifier = Modifier.size(28.dp).clickable { menuOpen = true })
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        if (isMine) DropdownMenuItem(text = { Text("Delete") }, onClick = { menuOpen = false; onDelete(item) })
                        else DropdownMenuItem(text = { Text("Report") }, onClick = { menuOpen = false; onReport(author, item) })
                    }
                }
                Spacer(Modifier.width(6.dp))
                Icon(Icons.Rounded.Close, "Close", tint = Color.White, modifier = Modifier.size(28.dp).clickable { onClose() })
            }
        }

        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 12.dp, vertical = 10.dp)) {
            if (!item.caption.isNullOrBlank() && item.type != "text") {
                Text(item.caption, color = Color.White, fontSize = 15.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp))
            }
            if (isMine) {
                Box(
                    Modifier.clip(RoundedCornerShape(20.dp)).background(Color(0x40000000)).clickable { onShowViewers(item) }
                        .padding(horizontal = 14.dp, vertical = 9.dp),
                ) { Text("${item.views ?: 0} views", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Medium) }
            } else {
                Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    StoryStyle.reactions.forEach { e ->
                        Box(
                            Modifier.size(38.dp).clip(CircleShape)
                                .background(if (item.mine == e) Color(0x66BEF42E) else Color(0x40000000))
                                .clickable { onReact(author, item, e) },
                            contentAlignment = Alignment.Center,
                        ) { Text(e, fontSize = 18.sp) }
                    }
                }
                var text by remember(item.id) { mutableStateOf("") }
                BasicTextField(
                    value = text,
                    onValueChange = { if (it.length <= 300) text = it },
                    singleLine = true,
                    textStyle = TextStyle(color = Color.White, fontSize = 14.sp),
                    cursorBrush = SolidColor(Color.White),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = {
                        if (text.isNotBlank()) { onReply(author, item, text.trim()); text = ""; focus.clearFocus() }
                    }),
                    modifier = Modifier.fillMaxWidth().height(42.dp).onFocusChanged { typing = it.isFocused },
                    decorationBox = { inner ->
                        Box(
                            Modifier.fillMaxSize().clip(RoundedCornerShape(21.dp)).border(1.dp, Color(0xCCFFFFFF), RoundedCornerShape(21.dp)).padding(horizontal = 16.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            if (text.isEmpty()) Text("Send message", color = Color(0xB3FFFFFF), fontSize = 14.sp)
                            inner()
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun StoryContent(item: StoryItem, playVideo: Boolean, onVideoDuration: (Long) -> Unit) {
    when (item.type) {
        "text" -> {
            val colors = StoryStyle.gradients[item.bg.coerceIn(0, StoryStyle.gradients.lastIndex)]
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(colors)), contentAlignment = Alignment.Center) {
                Text(item.text.orEmpty(), color = Color.White, fontSize = 28.sp, lineHeight = 36.sp, fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 32.dp))
            }
        }
        "video" -> StoryVideo(item.url.orEmpty(), playVideo, onVideoDuration)
        else -> AsyncImage(item.url, null, Modifier.fillMaxSize().background(Color.Black), contentScale = ContentScale.Fit)
    }
}

@androidx.annotation.OptIn(UnstableApi::class)
@Composable
private fun StoryVideo(url: String, playing: Boolean, onDuration: (Long) -> Unit) {
    val context = LocalContext.current
    val player = remember(url) {
        ExoPlayer.Builder(context).build().apply { setMediaItem(MediaItem.fromUri(url)); repeatMode = Player.REPEAT_MODE_OFF; prepare() }
    }
    DisposableEffect(player) {
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_READY && player.duration > 0) onDuration(player.duration) }
        }
        player.addListener(listener)
        onDispose { player.removeListener(listener); player.release() }
    }
    LaunchedEffect(playing) { player.playWhenReady = playing }
    AndroidView(
        factory = { ctx -> PlayerView(ctx).apply { useController = false; resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT; this.player = player } },
        update = { it.player = player },
        modifier = Modifier.fillMaxSize(),
    )
}

private fun timeAgo(ts: Long): String {
    val m = ((System.currentTimeMillis() - ts) / 60_000L).coerceAtLeast(0)
    return when { m < 1 -> "now"; m < 60 -> "${m}m"; else -> "${m / 60}h" }
}
