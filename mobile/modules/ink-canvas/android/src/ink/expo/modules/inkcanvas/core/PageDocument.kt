package expo.modules.inkcanvas.core

import androidx.ink.geometry.Box
import androidx.ink.strokes.Stroke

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

  fun overlaps(minX: Float, minY: Float, maxX: Float, maxY: Float): Boolean {
    val b = box ?: return false
    return b.xMax >= minX && b.xMin <= maxX && b.yMax >= minY && b.yMin <= maxY
  }
}

/** What one change did to the page, for redrawing and for telling the app. */
internal class PageChange(val added: List<InkItem>, val removed: List<InkItem>)

/**
 * The lines on the page, in drawing order, and the history of changes for undo and redo. Lines
 * are never reordered, so drawing order is id order and an undone erase puts lines back in place.
 */
internal class PageDocument {
  val items = ArrayList<InkItem>()
  private var nextId = 1L
  private val undoStack = ArrayDeque<Step>()
  private val redoStack = ArrayDeque<Step>()

  /** One undoable step: lines that came and lines that went. Each list is in id order. */
  private class Step(val added: List<InkItem>, val removed: List<InkItem>)

  val canUndo: Boolean
    get() = undoStack.isNotEmpty()
  val canRedo: Boolean
    get() = redoStack.isNotEmpty()

  fun newId(): Long = nextId++

  /** New lines (ids from [newId], so they go on top), as one step. */
  fun add(newItems: List<InkItem>): PageChange {
    for (item in newItems) insert(item)
    remember(Step(newItems.sortedBy { it.id }, emptyList()))
    return PageChange(newItems, emptyList())
  }

  /** Takes lines off now; [rememberRemoved] makes all lines taken off so far one step, later. */
  fun takeOff(gone: Collection<InkItem>) {
    if (gone.isEmpty()) return
    val set = gone.toHashSet()
    items.removeAll { it in set }
  }

  fun rememberRemoved(gone: Collection<InkItem>) {
    if (gone.isNotEmpty()) remember(Step(emptyList(), gone.sortedBy { it.id }))
  }

  /** Takes everything off, as one step. */
  fun clear(): PageChange {
    val all = ArrayList(items)
    items.clear()
    if (all.isNotEmpty()) remember(Step(emptyList(), all))
    return PageChange(emptyList(), all)
  }

  /** Starts again with [newItems] and no history, as opening a page does. */
  fun replaceAll(newItems: List<InkItem>) {
    items.clear()
    items.addAll(newItems.sortedBy { it.id })
    undoStack.clear()
    redoStack.clear()
  }

  fun undo(): PageChange? {
    val step = undoStack.removeLastOrNull() ?: return null
    redoStack.addLast(step)
    return apply(added = step.removed, removed = step.added)
  }

  fun redo(): PageChange? {
    val step = redoStack.removeLastOrNull() ?: return null
    undoStack.addLast(step)
    return apply(added = step.added, removed = step.removed)
  }

  private fun apply(added: List<InkItem>, removed: List<InkItem>): PageChange {
    takeOff(removed)
    for (item in added) insert(item)
    return PageChange(added, removed)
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

  companion object {
    const val HISTORY = 300
  }
}
