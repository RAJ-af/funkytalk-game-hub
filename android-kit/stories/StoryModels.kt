package com.funkytalk.app.ui.stories // change to your package

import androidx.compose.ui.graphics.Color

/** One tile in the Stories row. A tile can have a story, a note, or both. */
data class StoryTile(
    val uid: String,
    val name: String,
    val avatarUrl: String?,
    val hasStory: Boolean,
    val seen: Boolean,
    val noteText: String? = null,
    val noteEmoji: String? = null,
    val isMe: Boolean = false,
)

/** Mirrors the hub's feed:get items. type = "image" | "video" | "text". */
data class StoryItem(
    val id: String,
    val type: String,
    val url: String? = null,
    val text: String? = null,
    val bg: Int = 0,
    val caption: String? = null,
    val ts: Long,
    val exp: Long,
    val seen: Boolean = false,
    val reactions: Int = 0,
    val mine: String? = null,
    val views: Int? = null, // only filled for my own stories
)

data class StoryAuthor(
    val uid: String,
    val name: String,
    val avatarUrl: String?,
    val items: List<StoryItem>,
    val allSeen: Boolean,
)

object StoryStyle {
    val lime = Color(0xFFBEF42E)
    val orange = Color(0xFFFF8A3D)
    val seenRing = Color(0xFF4A4D55)
    val chip = Color(0xFF23262D)
    val chipBorder = Color(0xFF3A3E47)
    val avatarFallback = Color(0xFF1B1E24)
    val onChip = Color(0xFFECEEF2)
    val mutedText = Color(0xFF8B909B)
    val screenBg = Color(0xFF120D11)

    /** Text story backgrounds. The hub sends the index in `bg` (0-9). */
    val gradients: List<List<Color>> = listOf(
        listOf(Color(0xFF8E0E45), Color(0xFFFF2D6F), Color(0xFFFF9A3D)),
        listOf(Color(0xFF1B2B6B), Color(0xFF3F5EFB), Color(0xFF7AD7F0)),
        listOf(Color(0xFF0B3D2E), Color(0xFF1FA67A), Color(0xFFBEF42E)),
        listOf(Color(0xFF3B0A5C), Color(0xFF9B3DD6), Color(0xFFFF7AC8)),
        listOf(Color(0xFF5C1A0A), Color(0xFFE5532D), Color(0xFFFFC857)),
        listOf(Color(0xFF0F2027), Color(0xFF203A43), Color(0xFF2C5364)),
        listOf(Color(0xFF42275A), Color(0xFF734B6D), Color(0xFFE8A5A5)),
        listOf(Color(0xFF134E5E), Color(0xFF71B280), Color(0xFFE6F2A2)),
        listOf(Color(0xFF232526), Color(0xFF414345), Color(0xFF8E9EAB)),
        listOf(Color(0xFFB91D73), Color(0xFFF953C6), Color(0xFFFFE259)),
    )

    /** Same six the hub accepts for story reactions. */
    val reactions = listOf("❤️", "😂", "🔥", "😮", "😭", "👏")
}
