package com.funkytalk.app.ui.stories

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.matchParentSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage

/**
 * Compact stories row (about 104 dp high). Tiles are plain circular photos: no avatar frames, no flags, no level badge.
 * The story ring is drawn OUTSIDE the photo, so it never clashes with decorated avatars elsewhere in the app.
 * Pass: me first, then people who have a story or a note (unseen first).
 */
@Composable
fun StoriesRow(
    tiles: List<StoryTile>,
    onOpen: (StoryTile) -> Unit,      // caller decides: has story -> viewer, otherwise profile
    onAddStory: () -> Unit,           // "+" badge or my tile without a story
    onEditNote: () -> Unit,           // my note bubble
    modifier: Modifier = Modifier,
) {
    LazyRow(
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        items(tiles, key = { it.uid }) { tile ->
            StoryTileView(tile, onOpen = { onOpen(tile) }, onAddStory = onAddStory, onEditNote = onEditNote)
        }
    }
}

@Composable
private fun StoryTileView(tile: StoryTile, onOpen: () -> Unit, onAddStory: () -> Unit, onEditNote: () -> Unit) {
    Box(Modifier.width(66.dp).height(104.dp)) {
        Column(Modifier.align(Alignment.BottomCenter), horizontalAlignment = Alignment.CenterHorizontally) {
            StoryAvatar(
                tile = tile,
                onClick = { if (tile.isMe && !tile.hasStory) onAddStory() else onOpen() },
                onPlus = onAddStory,
            )
            Text(
                text = if (tile.isMe) "You" else tile.name,
                color = if (tile.hasStory && tile.seen) StoryStyle.mutedText else StoryStyle.onChip,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
        val hasNote = !tile.noteText.isNullOrBlank()
        if (hasNote || tile.isMe) {
            NoteBubble(
                text = if (hasNote) tile.noteText!! else "Note...",
                emoji = tile.noteEmoji,
                placeholder = !hasNote,
                onClick = { if (tile.isMe) onEditNote() else onOpen() },
                modifier = Modifier.align(Alignment.TopCenter),
            )
        }
    }
}

@Composable
private fun StoryAvatar(tile: StoryTile, onClick: () -> Unit, onPlus: () -> Unit) {
    Box(Modifier.size(62.dp).clip(CircleShape).clickable { onClick() }, contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize()) {
            if (tile.hasStory) {
                val w = 3.dp.toPx()
                val brush: Brush = if (tile.seen) SolidColor(StoryStyle.seenRing)
                else Brush.sweepGradient(listOf(StoryStyle.lime, StoryStyle.orange, StoryStyle.lime))
                drawCircle(brush = brush, radius = size.minDimension / 2f - w / 2f, style = Stroke(width = w))
            }
        }
        val photo = Modifier.size(if (tile.hasStory) 52.dp else 58.dp).clip(CircleShape).background(StoryStyle.avatarFallback)
        if (tile.avatarUrl != null) {
            AsyncImage(model = tile.avatarUrl, contentDescription = tile.name, contentScale = ContentScale.Crop, modifier = photo)
        } else {
            Box(photo, contentAlignment = Alignment.Center) {
                Text(tile.name.take(1).uppercase(), color = StoryStyle.onChip, fontSize = 18.sp, fontWeight = FontWeight.Medium)
            }
        }
        if (tile.isMe) {
            Box(
                Modifier.align(Alignment.BottomEnd).size(20.dp).clip(CircleShape).background(StoryStyle.lime)
                    .border(2.dp, StoryStyle.screenBg, CircleShape).clickable { onPlus() },
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Rounded.Add, contentDescription = "Add story", tint = Color(0xFF0F1400), modifier = Modifier.size(13.dp)) }
        }
    }
}

@Composable
private fun NoteBubble(text: String, emoji: String?, placeholder: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(14.dp)
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            Modifier.wrapContentWidth(unbounded = true).widthIn(max = 92.dp).clip(shape)
                .background(StoryStyle.chip).border(0.5.dp, StoryStyle.chipBorder, shape)
                .clickable { onClick() }.padding(horizontal = 9.dp, vertical = 5.dp),
        ) {
            Text(
                text = if (emoji.isNullOrBlank()) text else "$text $emoji",
                color = if (placeholder) StoryStyle.mutedText else StoryStyle.onChip,
                fontSize = 10.5.sp, lineHeight = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
            )
        }
        Box(Modifier.padding(top = 2.dp).size(6.dp).clip(CircleShape).background(StoryStyle.chip))
    }
}
