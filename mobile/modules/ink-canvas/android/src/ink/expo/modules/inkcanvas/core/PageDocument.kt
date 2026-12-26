package expo.modules.inkcanvas.core

import android.graphics.Path
import androidx.ink.geometry.Box
import androidx.ink.strokes.Stroke
import androidx.ink.strokes.StrokeInput
import expo.modules.inkcanvas.brushes.InkBrushes

/** A finished line on the page. Its id also gives its place: lines are drawn in id order. */
internal class InkItem(
  val id: Long,
  val stroke: Stroke,
  /** The pen it was written with (see InkBrushes). */
  val kind: String,
  /** The name and version the draft format keeps for its brush. */
  val brushName: String,
  val highlighter: Boolean,
) {
  /** Where it is on the page (page units), or null if it has no shape. */
  val box: Box? = stroke.shape.computeBoundingBox()

  /** The inside of a shape (see InkBrushes.FILL): painted, not drawn as a line. */
  val fill = kind == InkBrushes.FILL

  /** The outline whose inside a fill paints, page units; null for a line. */
  val fillPath: Path? by lazy {
    if (!fill) return@lazy null
    val inputs = stroke.inputs
    val input = StrokeInput()
    Path().apply {
      for (i in 0 until inputs.size) {
        inputs.populate(i, input)
        if (i == 0) moveTo(input.x, input.y) else lineTo(input.x, input.y)
      }
      close()
    }
  }

  fun overlaps(minX: Float, minY: Float, maxX: Float, maxY: Float): Boolean {
    val b = box ?: return false
    return b.xMax >= minX && b.xMin <= maxX && b.yMax >= minY && b.yMin <= maxY
  }
}

/** What one change did to the page, for redrawing and for telling the app. */
internal class PageChange(
  val added: List<InkItem>,
  val removed: List<InkItem>,
  val addedTexts: List<TextItem> = emptyList(),
  val removedTexts: List<TextItem> = emptyList(),
)

/**
 * The lines and typed texts on the page, in drawing order, and the history of changes for undo
 * and redo. Nothing is reordered, so drawing order is id order and an undone erase puts lines
 * back in place. Lines and texts share ids; texts are drawn over the lines.
 */
internal class PageDocument {
  val items = ArrayList<InkItem>()
  val texts = ArrayList<TextItem>()
  private var nextId = 1L
  private val undoStack = ArrayDeque<Step>()
  private val redoStack = ArrayDeque<Step>()

  /** One undoable step: lines and texts that came and that went. Each list is in id order. */
  private class Step(
    val added: List<InkItem>,
    val removed: List<InkItem>,
    val addedTexts: List<TextItem> = emptyList(),
    val removedTexts: List<TextItem> = emptyList(),
  )

  val canUndo: Boolean
    get() = undoStack.isNotEmpty()
  val canRedo: Boolean
    get() = redoStack.isNotEmpty()

  fun newId(): Long = nextId++

  /** New lines and texts (ids from [newId], so they go on top), as one step. */
  fun add(newItems: List<InkItem>, newTexts: List<TextItem> = emptyList()): PageChange {
    for (item in newItems) insert(item)
    for (text in newTexts) insertText(text)
    remember(Step(newItems.sortedBy { it.id }, emptyList(), newTexts.sortedBy { it.id }, emptyList()))
    return PageChange(newItems, emptyList(), newTexts, emptyList())
  }

  /** Texts off the page now, without a step (see [rememberRemoved]). */
  fun takeOffTexts(gone: Collection<TextItem>) {
    if (gone.isEmpty()) return
    val ids = gone.mapTo(HashSet()) { it.id }
    texts.removeAll { it.id in ids }
  }

  /** Takes lines off now; [rememberRemoved] makes all lines taken off so far one step, later. */
  fun takeOff(gone: Collection<InkItem>) {
    if (gone.isEmpty()) return
    val set = gone.toHashSet()
    items.removeAll { it in set }
  }

  fun rememberRemoved(gone: Collection<InkItem>, goneTexts: Collection<TextItem> = emptyList()) {
    if (gone.isNotEmpty() || goneTexts.isNotEmpty()) {
      remember(Step(emptyList(), gone.sortedBy { it.id }, emptyList(), goneTexts.sortedBy { it.id }))
    }
  }

  /**
   * Swaps lines for others in one step, as moving a selection does: [came] are the same lines
   * moved, keeping their ids, so they keep their place in the drawing order.
   */
  fun swap(
    gone: List<InkItem>,
    came: List<InkItem>,
    goneTexts: List<TextItem> = emptyList(),
    cameTexts: List<TextItem> = emptyList(),
  ): PageChange {
    takeOff(gone)
    takeOffTexts(goneTexts)
    for (item in came) insert(item)
    for (text in cameTexts) insertText(text)
    remember(Step(came.sortedBy { it.id }, gone.sortedBy { it.id }, cameTexts.sortedBy { it.id }, goneTexts.sortedBy { it.id }))
    return PageChange(came, gone, cameTexts, goneTexts)
  }

  /** Takes everything off, as one step. */
  fun clear(): PageChange {
    val all = ArrayList(items)
    val allTexts = ArrayList(texts)
    items.clear()
    texts.clear()
    if (all.isNotEmpty() || allTexts.isNotEmpty()) remember(Step(emptyList(), all, emptyList(), allTexts))
    return PageChange(emptyList(), all, emptyList(), allTexts)
  }

  /** Starts again with [newItems] and [newTexts] and no history, as opening a page does. */
  fun replaceAll(newItems: List<InkItem>, newTexts: List<TextItem> = emptyList()) {
    items.clear()
    items.addAll(newItems.sortedBy { it.id })
    texts.clear()
    texts.addAll(newTexts.sortedBy { it.id })
    undoStack.clear()
    redoStack.clear()
  }

  fun undo(): PageChange? {
    val step = undoStack.removeLastOrNull() ?: return null
    redoStack.addLast(step)
    return apply(step.removed, step.added, step.removedTexts, step.addedTexts)
  }

  fun redo(): PageChange? {
    val step = redoStack.removeLastOrNull() ?: return null
    undoStack.addLast(step)
    return apply(step.added, step.removed, step.addedTexts, step.removedTexts)
  }

  private fun apply(added: List<InkItem>, removed: List<InkItem>, addedTexts: List<TextItem>, removedTexts: List<TextItem>): PageChange {
    takeOff(removed)
    takeOffTexts(removedTexts)
    for (item in added) insert(item)
    for (text in addedTexts) insertText(text)
    return PageChange(added, removed, addedTexts, removedTexts)
  }

  private fun remember(step: Step) {
    undoStack.addLast(step)
    while (undoStack.size > HISTORY) undoStack.removeFirst()
    redoStack.clear()
  }

  /** Puts [item] in its place by id (at the end, for a new line). */
  private fun insert(item: InkItem) {
    if (items.isEmpty() || items[items.size - 1].id < item.id) {
      items.add(item)
      return
    }
    var lo = 0
    var hi = items.size
    while (lo < hi) {
      val mid = (lo + hi) ushr 1
      if (items[mid].id < item.id) lo = mid + 1 else hi = mid
    }
    items.add(lo, item)
  }

  private fun insertText(text: TextItem) {
    var at = texts.size
    while (at > 0 && texts[at - 1].id > text.id) at--
    texts.add(at, text)
  }

  companion object {
    const val HISTORY = 300
  }
}
