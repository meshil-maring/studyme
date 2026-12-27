package expo.modules.inkcanvas.editor

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.TextWatcher
import android.text.style.LeadingMarginSpan
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import expo.modules.inkcanvas.editor.MarkdownPlan.Kind
import expo.modules.inkcanvas.editor.MarkdownPlan.Line
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * A text box for the app's notes that shows them formatted as they are typed: the text is the
 * note's Markdown as written (so the app reads and saves it as before), and MarkdownStyler hides its
 * marks and draws what they mean. The cursor steps over hidden marks; a backspace at the start of a
 * list item takes its bullet off; Enter goes on with the list; a tap on a checkbox ticks it.
 */
@SuppressLint("ViewConstructor", "AppCompatCustomView")
internal class RichEditText(context: Context) : EditText(context) {
  interface Listener {
    /** The text changed by typing (or a tap on a checkbox), not by setTextFromApp. */
    fun textChanged(text: String)

    fun selectionChanged(start: Int, end: Int)

    fun focusChanged(focused: Boolean)

    /** How tall the text is now, and how wide it is when no line wraps (px). */
    fun sizeChanged(height: Int, width: Int)

    /** Where the room kept for each table is: its top and left (px). */
    fun gapsMoved(places: List<Pair<Int, Int>>) = Unit

    /** A backspace right under a table drawn over the box: the cursor goes into the table. */
    fun tableEntered(table: Int) = Unit
  }

  var listener: Listener? = null
  val styler = MarkdownStyler(resources.displayMetrics.density)

  // Set once the fields below are ready: the EditText's own constructor already calls back.
  private var ready = false

  /** Between a change of the text and its styling: the cursor is put right once it is styled. */
  private var editing = false

  /** The app is setting the text: no textChanged for it. */
  private var fromApp = false

  /** This box's own changes inside a change (going on with a list). */
  private var adjusting = false

  /** Where a single "\n" was just typed, to go on with a list. */
  private var enterAt = -1
  private var snapping = false
  private var lastStart = -1
  private var lastEnd = -1
  private var lastHeight = -1
  private var lastWidth = -1
  private var lastGaps: List<Pair<Int, Int>> = emptyList()

  /**
   * Android gives the cursor to another text box when the one that had it goes away (a table's
   * cell, once written). With this, the box only takes it from a tap, the app or a keyboard's keys.
   */
  var keepsFocusToItself = false
  private var mayFocus = false

  /** The box grows with its text (the app sets its height): it never scrolls itself. */
  var grows = true

  // A touch on a checkbox: which line's (its start), and where it went down.
  private var checkLine = -1
  private var downX = 0f
  private var downY = 0f
  private val slop = ViewConfiguration.get(context).scaledTouchSlop

  init {
    background = null
    setPadding(0, 0, 0, 0)
    includeFontPadding = false
    gravity = Gravity.TOP or Gravity.START
    inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or
      InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
    imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI
    isVerticalScrollBarEnabled = false
    overScrollMode = OVER_SCROLL_NEVER
    setHorizontallyScrolling(false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      // As the handwritten page lays its texts out (RichText), so a text box wraps the same way.
      breakStrategy = Layout.BREAK_STRATEGY_SIMPLE
      hyphenationFrequency = Layout.HYPHENATION_FREQUENCY_NONE
    }
    addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(s: CharSequence, start: Int, count: Int, after: Int) {
        editing = true
      }

      override fun onTextChanged(s: CharSequence, start: Int, before: Int, count: Int) {
        if (adjusting || fromApp) return
        enterAt = if (before == 0 && count == 1 && start < s.length && s[start] == '\n') start else -1
      }

      override fun afterTextChanged(s: Editable) {
        if (adjusting) return
        if (!fromApp && enterAt >= 0) {
          val at = enterAt
          enterAt = -1
          adjusting = true
          try {
            // In a table's cell, only a new line.
            if (styler.cellAlign == null) goOnWithList(s, at)
          } finally {
            adjusting = false
          }
        }
        restyle(false)
        editing = false
        if (!fromApp) listener?.textChanged(s.toString())
        settleSelection(force = false)
        reportHeight()
      }
    })
    filters = arrayOf(keepingTables())
    ready = true
  }

  /**
   * What is typed or deleted next to a table drawn over the box leaves the table on lines of its
   * own (besideTables in mobile/src/lib/markdown-keys.ts): a keyboard can delete a whole word, or
   * the "\n" next to the table. Taking all of a table out is fine; part of one stays as it is.
   */
  private fun keepingTables() = InputFilter { source, start, end, dest, from, to ->
    if (!ready || fromApp || adjusting || styler.gaps == null) return@InputFilter null
    val typed = source.subSequence(start, end).toString()
    var insert = typed
    val lines = styler.lines
    var k = 0
    while (k < lines.size) {
      if (lines[k].table < 0) {
        k++
        continue
      }
      val first = lines[k]
      while (k + 1 < lines.size && lines[k + 1].table == first.table) k++
      val a = first.start
      val b = lines[k].start + lines[k].length
      k++
      if (from <= a && to >= b) continue
      if (to > a && from < b) return@InputFilter dest.subSequence(from, to)
      if (to == a) {
        val before = insert.lastOrNull() ?: dest.getOrNull(from - 1)
        if (before != null && before != '\n') insert += "\n"
      } else if (from == b) {
        val after = insert.firstOrNull() ?: dest.getOrNull(to)
        if (after != null && after != '\n') insert = "\n" + insert
      }
    }
    if (insert == typed) null else insert
  }

  // --- Looks ------------------------------------------------------------------------------

  fun restyle(all: Boolean) {
    val text = editableText ?: return
    styler.restyle(text, paint, all)
  }

  fun setCursorColor(color: Int) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val d = resources.displayMetrics.density
      textCursorDrawable = GradientDrawable().apply {
        setColor(color)
        setSize(max(2, (2 * d).toInt()), 0)
      }
    }
    highlightColor = (color and 0x00FFFFFF) or 0x55000000
  }

  fun setMaxLength(max: Int?) {
    filters = if (max != null && max > 0) arrayOf(keepingTables(), InputFilter.LengthFilter(max)) else arrayOf(keepingTables())
  }

  // --- Text from the app -------------------------------------------------------------------

  /** The app's text (after an edit of its own: a command, undo): only what differs is replaced. */
  fun setTextFromApp(value: String) {
    val text = editableText ?: return
    val now = text.toString()
    if (now == value) return
    if (now.isEmpty()) {
      // A note opening: styled before it is shown, so it is laid out once.
      val styled = SpannableStringBuilder(value)
      styler.restyle(styled, paint, true)
      fromApp = true
      try {
        setText(styled)
      } finally {
        fromApp = false
      }
      return
    }
    var head = 0
    val most = min(now.length, value.length)
    while (head < most && now[head] == value[head]) head++
    var tail = 0
    while (tail < most - head && now[now.length - 1 - tail] == value[value.length - 1 - tail]) tail++
    fromApp = true
    try {
      BaseInputConnection.removeComposingSpans(text)
      text.replace(head, now.length - tail, value, head, value.length - tail)
    } finally {
      fromApp = false
    }
  }

  fun setSelectionFromApp(start: Int, end: Int) {
    val length = text?.length ?: 0
    setSelection(start.coerceIn(0, length), end.coerceIn(0, length))
  }

  // --- The cursor ----------------------------------------------------------------------------

  override fun onSelectionChanged(selStart: Int, selEnd: Int) {
    super.onSelectionChanged(selStart, selEnd)
    if (!ready || editing || snapping) return
    settleSelection(force = false)
  }

  /** Keeps the cursor out of hidden marks, and tells the app where it is. */
  private fun settleSelection(force: Boolean) {
    val start = selectionStart
    val end = selectionEnd
    if (start < 0 || end < 0) return
    val from = if (lastStart < 0) start else lastStart
    val a = styler.snap(start, from)
    val b = if (start == end) a else styler.snap(end, if (lastEnd < 0) end else lastEnd)
    if (a != start || b != end) {
      snapping = true
      try {
        setSelection(min(a, text.length), min(b, text.length))
      } finally {
        snapping = false
      }
    }
    val s = selectionStart
    val e = selectionEnd
    if (force || s != lastStart || e != lastEnd) {
      lastStart = s
      lastEnd = e
      listener?.selectionChanged(s, e)
    }
  }

  override fun onFocusChanged(focused: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
    super.onFocusChanged(focused, direction, previouslyFocusedRect)
    if (!ready) return
    listener?.focusChanged(focused)
    if (focused) settleSelection(force = true)
  }

  // --- Typing ------------------------------------------------------------------------------

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
    val base = super.onCreateInputConnection(outAttrs) ?: return null
    return object : InputConnectionWrapper(base, true) {
      override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
        if (beforeLength == 1 && afterLength == 0 && backspace()) return true
        return super.deleteSurroundingText(beforeLength, afterLength)
      }

      override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean {
        if (beforeLength == 1 && afterLength == 0 && backspace()) return true
        return super.deleteSurroundingTextInCodePoints(beforeLength, afterLength)
      }
    }
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (keyCode == KeyEvent.KEYCODE_DEL && backspace()) return true
    return super.onKeyDown(keyCode, event)
  }

  /** Pasted text keeps no other app's styles: only its words, which are styled here. */
  override fun onTextContextMenuItem(id: Int): Boolean =
    super.onTextContextMenuItem(if (id == android.R.id.paste && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) android.R.id.pasteAsPlainText else id)

  /**
   * A backspace where something hidden is in the way, done as the student would expect from what
   * they see. False: an ordinary backspace.
   */
  private fun backspace(): Boolean {
    val text = editableText ?: return false
    val pos = selectionStart
    if (pos != selectionEnd || pos <= 0) return false
    val line = styler.lineAt(pos) ?: return false
    val start = line.start
    val lead = styler.leadOf(line)

    // At the start of a list item or heading: its marker goes (the indent stays); then the indent.
    if (pos == start + lead && lead > 0) {
      when (line.kind) {
        Kind.HEADING, Kind.BULLET, Kind.NUMBER, Kind.CHECK -> {
          val indent = indentLength(text, start, start + lead)
          text.replace(start + indent, start + lead, "")
          return true
        }
        Kind.TEXT -> if (line.indent > 0 && line.prefix > 0) {
          val indent = indentLength(text, start, start + lead)
          val stepFrom = if (indent > 0 && text[start + indent - 1] == '\t') indent - 1 else max(0, indent - 2)
          text.replace(start + stepFrom, start + indent, "")
          return true
        }
        else -> Unit
      }
    }

    // Past hidden marks, the character the student sees before the cursor.
    val visible = styler.visibleBefore(pos)
    if (visible < 0 || pos == start) {
      if (atLineStart(text, line)) return true
      if (pos == start) return false
      // Only marks between the line's start and the cursor. A box's title, an equation or a table
      // row isn't joined to the line above (that would undo the block): the cursor goes up.
      if (line.kind == Kind.TITLE || line.kind == Kind.MATH || line.kind == Kind.ROW) return moveUp(line)
      text.replace(start - 1, start, "")
      return true
    }
    // The last character between a pair of marks: the pair goes with it.
    val pair = pairAround(line, visible)
    if (pair != null) {
      text.replace(pair.first, pair.second, "")
      dropEmptyPair(text, pair.first)
      return true
    }
    if (visible != pos - 1) {
      deleteChar(text, visible)
      return true
    }
    return false
  }

  /** The pair of hidden marks right round the character at `at`, if there is one. */
  private fun pairAround(line: Line, at: Int): Pair<Int, Int>? {
    val rel = at - line.start
    for (run in line.runs) {
      if (!run.hide || run.end != rel) continue
      val close = line.runs.firstOrNull { it.hide && it.start == rel + 1 && it.end - it.start == run.end - run.start } ?: continue
      return (line.start + run.start) to (line.start + close.end)
    }
    return null
  }

  /** "****" (or "____", "====", "~~~~") left at `at` once its words went: it goes too. */
  private fun dropEmptyPair(text: Editable, at: Int) {
    for (mark in EMPTY_PAIRS) {
      val half = mark.length / 2
      if (at - half >= 0 && at + half <= text.length && text.subSequence(at - half, at + half).toString() == mark) {
        text.replace(at - half, at + half, "")
        return
      }
    }
  }

  /** The cursor goes to the end of the nearest line above that shows. */
  private fun moveUp(line: Line): Boolean {
    val k = styler.indexOf(line)
    for (j in k - 1 downTo 0) {
      val shown = styler.lineNumber(j) ?: break
      if (!styler.hiddenLine(shown)) {
        setSelection(shown.start + shown.length)
        return true
      }
    }
    return true
  }

  private fun deleteChar(text: Editable, at: Int) {
    // A pair of surrogates (an emoji) goes together.
    val from = if (at > 0 && Character.isLowSurrogate(text[at]) && Character.isHighSurrogate(text[at - 1])) at - 1 else at
    text.replace(from, at + 1, "")
  }

  /**
   * A backspace at the start of a line whose line above is hidden: a dividing line or a picture
   * goes; the start of an alignment block, a box without a title or code takes the block off its
   * lines; otherwise the cursor goes up to the end of the line above, and nothing is deleted.
   */
  private fun atLineStart(text: Editable, line: Line): Boolean {
    val k = styler.indexOf(line)
    if (k <= 0) return true
    val above = styler.lineNumber(k - 1) ?: return false
    val written = text.subSequence(above.start, above.start + above.length).toString().trim()
    if (!styler.hiddenLine(above) && above.kind != Kind.TITLE) return false
    when {
      above.kind == Kind.RULE || (above.kind == Kind.LABEL && above.label == "Picture") -> {
        text.replace(above.start, above.start + above.length + 1, "")
        return true
      }
      above.kind == Kind.LABEL && above.label?.startsWith("Code") == true -> {
        // The code's closing "```", then its opening one.
        var j = k
        while (j < styler.lines.size && styler.lines[j].kind == Kind.CODE) j++
        val close = styler.lineNumber(j)
        if (close != null && close.kind == Kind.FENCE && text.subSequence(close.start, close.start + close.length).trim().startsWith("```")) {
          removeLine(text, close)
        }
        removeLine(text, above)
        return true
      }
      above.kind == Kind.FENCE && written.startsWith(":::") && written != ":::" -> {
        val close = closingOf(text, k - 1)
        if (close != null) removeLine(text, close)
        removeLine(text, above)
        return true
      }
    }
    if (above.table >= 0) {
      listener?.tableEntered(above.table)
      return true
    }
    // Up to the end of the nearest line that shows.
    return moveUp(line)
  }

  private fun removeLine(text: Editable, line: Line) {
    val end = min(text.length, line.start + line.length + 1)
    // The text's last line: its "\n" is the one before it.
    val start = if (end == line.start + line.length && line.start > 0) line.start - 1 else line.start
    text.replace(start, end, "")
  }

  /** The ":::" line closing the block opened on line `open`, if there is one. */
  private fun closingOf(text: Editable, open: Int): Line? {
    var depth = 0
    for (j in open + 1 until styler.lines.size) {
      val line = styler.lines[j]
      val t = text.subSequence(line.start, line.start + line.length).toString().trim()
      if (t == ":::") {
        if (depth == 0) return line
        depth--
      } else if (t.startsWith(":::") && !t.startsWith(":::image", ignoreCase = true) && t.length > 3 && t[3].isLetter()) {
        depth++
      }
    }
    return null
  }

  private fun indentLength(text: CharSequence, from: Int, to: Int): Int {
    var k = from
    while (k < to && (text[k] == ' ' || text[k] == '\t')) k++
    return k - from
  }

  /**
   * After Enter: a list goes on (the next number or letter, an empty checkbox), an empty item ends
   * the list, an indented line keeps its indent, and a table gets a new row.
   */
  private fun goOnWithList(text: Editable, at: Int) {
    val lineStart = text.lastIndexOf('\n', at - 1) + 1
    val line = text.subSequence(lineStart, at).toString()
    val rest = text.subSequence(at + 1, text.length).toString()
    val restOfLine = rest.substringBefore('\n')
    val item = LIST.find(line)
    if (item != null) {
      val lead = item.groupValues[1]
      val marker = item.groupValues[2]
      val words = item.groupValues[5]
      if (words.isBlank() && restOfLine.isBlank()) {
        // Enter on an empty item: the item stops being one (and no new line).
        text.replace(lineStart, at + 1, "")
        return
      }
      val number = item.groupValues[3]
      val letter = item.groupValues[4]
      val next = when {
        number.isNotEmpty() -> "${(number.toLongOrNull() ?: 0L) + 1}. "
        letter.isNotEmpty() -> "${nextLetter(letter[0])}. "
        marker.contains('[') -> "${marker[0]} [ ] "
        else -> marker
      }
      insertAfterBreak(text, at, lead + next)
      return
    }
    val trimmed = line.trim()
    if (trimmed.startsWith("|") && trimmed.length > 1 && restOfLine.isEmpty()) {
      val cells = trimmed.trim('|').split('|')
      if (cells.all { it.isBlank() }) {
        // Enter on an empty row: the row goes, leaving an empty line below the table.
        text.replace(lineStart, at + 1, "")
        return
      }
      insertAfterBreak(text, at, "|" + " |".repeat(cells.size))
      setSelection(min(text.length, at + 3))
      return
    }
    val indent = line.takeWhile { it == ' ' || it == '\t' }
    if (indent.isNotEmpty() && trimmed.isNotEmpty() && !trimmed.startsWith("#") && !trimmed.startsWith(":::")) {
      insertAfterBreak(text, at, indent)
    }
  }

  private fun insertAfterBreak(text: Editable, at: Int, words: String) {
    text.insert(at + 1, words)
    setSelection(min(text.length, at + 1 + words.length))
  }

  private fun nextLetter(letter: Char): String {
    val n = letter.uppercaseChar() - 'A' + 2
    if (n > 26) return n.toString()
    val upper = ('A' + n - 1)
    return (if (letter.isLowerCase()) upper.lowercaseChar() else upper).toString()
  }

  // --- Checkboxes ----------------------------------------------------------------------------

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        checkLine = checkAt(event.x, event.y)
        if (checkLine >= 0) {
          downX = event.x
          downY = event.y
          parent?.requestDisallowInterceptTouchEvent(true)
          return true
        }
      }
      MotionEvent.ACTION_MOVE -> if (checkLine >= 0) {
        if (abs(event.x - downX) > slop || abs(event.y - downY) > slop) {
          checkLine = -1
          parent?.requestDisallowInterceptTouchEvent(false)
        }
        return true
      }
      MotionEvent.ACTION_UP -> if (checkLine >= 0) {
        val line = checkLine
        checkLine = -1
        toggleCheck(line)
        return true
      }
      MotionEvent.ACTION_CANCEL -> if (checkLine >= 0) {
        checkLine = -1
        return true
      }
    }
    return focusing { super.onTouchEvent(event) }
  }

  /** The start of the checklist item whose box is at (x, y), or -1. */
  private fun checkAt(x: Float, y: Float): Int {
    val layout = layout ?: return -1
    if (!isEnabled) return -1
    val line = layout.getLineForVertical((y - totalPaddingTop + scrollY).toInt())
    val offset = layout.getLineStart(line)
    val item = styler.lineAt(offset) ?: return -1
    if (item.kind != Kind.CHECK || item.start != offset) return -1
    val (from, to) = styler.checkArea(item)
    val at = x - totalPaddingLeft + scrollX
    return if (at in from..to) item.start else -1
  }

  /** Ticks the checklist item starting at `start`, or takes its tick off. */
  private fun toggleCheck(start: Int) {
    val text = editableText ?: return
    val line = styler.lineAt(start) ?: return
    if (line.kind != Kind.CHECK) return
    val open = text.indexOf('[', start)
    if (open < 0 || open + 1 >= start + line.prefix) return
    text.replace(open + 1, open + 2, if (line.done) " " else "x")
  }

  // --- Size ----------------------------------------------------------------------------------

  /** The box grows rather than scrolling: what it would scroll to is shown by the page around it. */
  override fun scrollTo(x: Int, y: Int) {
    if (grows) super.scrollTo(0, 0) else super.scrollTo(x, y)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    reportHeight()
  }

  fun reportHeight() {
    val layout = layout ?: return
    val height = layout.height + totalPaddingTop + totalPaddingBottom
    val width = naturalWidth()
    if (height != lastHeight || width != lastWidth) {
      lastHeight = height
      lastWidth = width
      listener?.sizeChanged(height, width)
    }
    if (styler.gaps == null) return
    val places = ArrayList<Pair<Int, Int>>()
    for ((k, line) in styler.lines.withIndex()) {
      if (line.table < 0 || (k > 0 && styler.lines[k - 1].table == line.table)) continue
      val at = min(line.start, text.length)
      places.add((layout.getLineTop(layout.getLineForOffset(at)) + totalPaddingTop) to (styler.gapLeft(line) + totalPaddingLeft))
    }
    if (places != lastGaps) {
      lastGaps = places
      listener?.gapsMoved(places)
    }
  }

  /**
   * How wide (px) the text is when no line wraps: its widest paragraph with its marker's margin,
   * or the placeholder while it is empty. The app makes the box this wide, up to its widest.
   */
  private fun naturalWidth(): Int {
    val text = editableText ?: return 0
    if (text.isEmpty()) return ceil(Layout.getDesiredWidth(hint ?: "", paint)).toInt() + totalPaddingLeft + totalPaddingRight
    var widest = 0f
    var start = 0
    while (start <= text.length) {
      val br = text.indexOf('\n', start).let { if (it < 0) text.length else it }
      var margin = 0
      for (span in text.getSpans(start, br, LeadingMarginSpan::class.java)) margin += span.getLeadingMargin(true)
      widest = max(widest, margin + Layout.getDesiredWidth(text, start, br, paint))
      start = br + 1
    }
    // Room for the cursor at the end of the widest line.
    return ceil(widest).toInt() + totalPaddingLeft + totalPaddingRight + max(2, (2 * resources.displayMetrics.density).toInt())
  }

  // --- Focus -------------------------------------------------------------------------------

  private val keyboard get() = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

  override fun requestFocus(direction: Int, previouslyFocusedRect: Rect?): Boolean {
    if (keepsFocusToItself && !mayFocus && isInTouchMode && !isFocused) return false
    return super.requestFocus(direction, previouslyFocusedRect)
  }

  /** Runs `act`, in which the box may take the cursor. */
  private inline fun <T> focusing(act: () -> T): T {
    val before = mayFocus
    mayFocus = true
    try {
      return act()
    } finally {
      mayFocus = before
    }
  }

  override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean =
    focusing { super.performAccessibilityAction(action, arguments) }

  fun focusFromApp() {
    if (!isFocused) focusing { requestFocus() }
    post { keyboard.showSoftInput(this, 0) }
  }

  /** Takes the cursor out (as React Native's text boxes do), and the keyboard down. */
  fun blurFromApp() {
    if (Build.VERSION.SDK_INT > Build.VERSION_CODES.P || !isInTouchMode) {
      clearFocus()
    } else {
      // On older Android, keeps the focus from going on to another view.
      val root = rootView as? ViewGroup
      if (root != null) {
        val before = root.descendantFocusability
        root.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        clearFocus()
        root.descendantFocusability = before
      } else {
        clearFocus()
      }
    }
    keyboard.hideSoftInputFromWindow(windowToken, 0)
  }

  companion object {
    /** "  - ", "- [ ] ", "3. ", "C. " in front of a line: its indent, marker, number or letter, and words. */
    private val LIST = Regex("^([ \\t]*)([-•] \\[[ xX]\\] |[-•] |(\\d+)\\. |([A-Za-z])\\. )(.*)$")

    /** A pair of marks with nothing between them, as the toolbar puts them in. */
    private val EMPTY_PAIRS = listOf("****", "____", "====", "~~~~")
  }
}
