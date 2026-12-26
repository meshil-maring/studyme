package expo.modules.inkcanvas.core

import android.graphics.Path
import androidx.ink.geometry.Box
import androidx.ink.strokes.Stroke
import androidx.ink.strokes.StrokeInput

/** A finished line on the page. Its id also gives its place: lines are drawn in id order. */
internal class InkItem(
  val id: Long,
  val stroke: Stroke,
  /** The pen it was written with (see InkBrushes). */
  val kind: String,
  /** The name and version the draft format keeps for its brush. */
  val brushName: String,
  val highlighter: Boolean,
  /** Drawn with the shape tool: what shape it is part of; null for writing. */
  val shape: ShapeInfo? = null,
) {
  /** Where it is on the page (page units), or null if it has no shape. */
  val box: Box? = stroke.shape.computeBoundingBox()

  /** The same line in another place or look, keeping its pen; its id unless given another. */
  fun with(stroke: Stroke, shape: ShapeInfo?, id: Long = this.id) = InkItem(id, stroke, kind, brushName, highlighter, shape)

  /** The outline's points (x, y pairs, page units), for a filled shape's inside. */
  private val outlinePoints: FloatArray by lazy {
    val inputs = stroke.inputs
    val input = StrokeInput()
    FloatArray(2 * inputs.size).also {
      for (i in 0 until inputs.size) {
        inputs.populate(i, input)
        it[2 * i] = input.x
        it[2 * i + 1] = input.y
      }
    }
  }

  /** The inside a filled shape paints in [ShapeInfo.fill] under its outline, page units; null when not filled. */
  val fillPath: Path? by lazy {
    if (shape?.fill == null || !shape.fillable) return@lazy null
    val p = outlinePoints
    Path().apply {
      for (k in 0 until p.size - 1 step 2) if (k == 0) moveTo(p[k], p[k + 1]) else lineTo(p[k], p[k + 1])
      close()
    }
  }

  /** Whether (x, y), page units, is inside this filled shape (even-odd, as its fill is painted). */
  fun insideFill(x: Float, y: Float): Boolean {
    if (fillPath == null) return false
    val b = box ?: return false
    if (x < b.xMin || x > b.xMax || y < b.yMin || y > b.yMax) return false
    val p = outlinePoints
    val n = p.size / 2
    var inside = false
    var j = n - 1
    for (i in 0 until n) {
      val xi = p[2 * i]
      val yi = p[2 * i + 1]
      val xj = p[2 * j]
      val yj = p[2 * j + 1]
      if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
      j = i
    }
    return inside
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
   *
   * With a [mergeKey], a swap right after another with the same key (nothing else done between,
   * nor undone) joins that one's step: dragging a slider over a shape's corners, or a finger over
   * the colour wheel, is one step.
   */
  fun swap(
    gone: List<InkItem>,
    came: List<InkItem>,
    goneTexts: List<TextItem> = emptyList(),
    cameTexts: List<TextItem> = emptyList(),
    mergeKey: Any? = null,
  ): PageChange {
    takeOff(gone)
    takeOffTexts(goneTexts)
    for (item in came) insert(item)
    for (text in cameTexts) insertText(text)
    val last = undoStack.lastOrNull()
    if (mergeKey != null && mergeKey === lastMergeKey && last != null && last === lastMerged) {
      // The step keeps each line and text as it was before the first swap, and takes its newest look.
      val added = LinkedHashMap<Long, InkItem>()
      for (item in last.added) added[item.id] = item
      val removed = LinkedHashMap<Long, InkItem>()
      for (item in last.removed) removed[item.id] = item
      for (item in gone) if (item.id !in added) removed[item.id] = item
      for (item in came) added[item.id] = item
      val addedTexts = LinkedHashMap<Long, TextItem>()
      for (text in last.addedTexts) addedTexts[text.id] = text
      val removedTexts = LinkedHashMap<Long, TextItem>()
      for (text in last.removedTexts) removedTexts[text.id] = text
      for (text in goneTexts) if (text.id !in addedTexts) removedTexts[text.id] = text
      for (text in cameTexts) addedTexts[text.id] = text
      val step = Step(
        added.values.sortedBy { it.id },
        removed.values.sortedBy { it.id },
        addedTexts.values.sortedBy { it.id },
        removedTexts.values.sortedBy { it.id },
      )
      undoStack.removeLast()
      undoStack.addLast(step)
      redoStack.clear()
      lastMerged = step
      return PageChange(came, gone, cameTexts, goneTexts)
    }
    remember(Step(came.sortedBy { it.id }, gone.sortedBy { it.id }, cameTexts.sortedBy { it.id }, goneTexts.sortedBy { it.id }))
    if (mergeKey != null) {
      lastMergeKey = mergeKey
      lastMerged = undoStack.lastOrNull()
    }
    return PageChange(came, gone, cameTexts, goneTexts)
  }

  // The last step a swap with a merge key made, and its key (see [swap]).
  private var lastMergeKey: Any? = null
  private var lastMerged: Step? = null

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
