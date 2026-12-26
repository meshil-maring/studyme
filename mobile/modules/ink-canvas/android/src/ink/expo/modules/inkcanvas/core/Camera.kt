package expo.modules.inkcanvas.core

import android.graphics.Matrix
import kotlin.math.max
import kotlin.math.min

/**
 * Where the page is on screen. Page units are the app's (a page is 1000 wide); at zoom 1 the page
 * fills the view's width. scrollX and scrollY are in screen pixels: the page's top left corner is
 * drawn at (-scrollX, -scrollY).
 */
internal class Camera {
  var viewWidth = 0f
    private set
  var viewHeight = 0f
    private set
  var pageWidth = PAGE_WIDTH
    private set
  var pageHeight = PAGE_HEIGHT
    private set
  var zoom = 1f
    private set
  var scrollX = 0f
    private set
  var scrollY = 0f
    private set

  /** A pinch or pan is going on: the page draws its saved pictures scaled, rather than redrawing them. */
  @Volatile var moving = false

  /**
   * More room below the page (screen pixels) while the keyboard covers the bottom of the view, so
   * a text being typed near the page's end can still be scrolled above it.
   */
  var extraBottom = 0f
    set(value) {
      field = max(0f, value)
      clamp()
    }

  /** Screen pixels per page unit. */
  val scale: Float
    get() = (if (viewWidth > 0f) viewWidth / pageWidth else 1f) * zoom

  fun setViewSize(width: Float, height: Float) {
    // Keep the same part of the page at the top when the view changes size (turning the phone).
    val topInPage = if (scale > 0f) scrollY / scale else 0f
    viewWidth = width
    viewHeight = height
    scrollY = topInPage * scale
    clamp()
  }

  fun setPageHeight(height: Float) {
    pageHeight = max(PAGE_HEIGHT / 4f, height)
    clamp()
  }

  fun worldToScreen(out: Matrix): Matrix {
    out.setScale(scale, scale)
    out.postTranslate(-scrollX, -scrollY)
    return out
  }

  fun screenToWorld(out: Matrix): Matrix {
    val s = scale
    out.setTranslate(scrollX, scrollY)
    out.postScale(1f / s, 1f / s)
    return out
  }

  fun toWorldX(screenX: Float) = (screenX + scrollX) / scale

  fun toWorldY(screenY: Float) = (screenY + scrollY) / scale

  fun panBy(dx: Float, dy: Float) {
    scrollX -= dx
    scrollY -= dy
    clamp()
  }

  /** A pinch step: the fingers moved by (dx, dy) and spread by [factor] around (focusX, focusY). */
  fun pinchBy(focusX: Float, focusY: Float, factor: Float, dx: Float, dy: Float) {
    scrollX -= dx
    scrollY -= dy
    val next = min(MAX_ZOOM, max(MIN_ZOOM, zoom * factor))
    val f = next / zoom
    scrollX = (scrollX + focusX) * f - focusX
    scrollY = (scrollY + focusY) * f - focusY
    zoom = next
    clamp()
  }

  private fun clamp() {
    val s = scale
    val contentWidth = pageWidth * s
    val contentHeight = pageHeight * s + BOTTOM_ROOM + extraBottom
    scrollX = if (contentWidth <= viewWidth) -(viewWidth - contentWidth) / 2f else min(max(0f, scrollX), contentWidth - viewWidth)
    scrollY = if (contentHeight <= viewHeight) 0f else min(max(0f, scrollY), contentHeight - viewHeight)
  }

  companion object {
    /** As in mobile/src/lib/ink.ts and ink-zoom.ts, except that the proof of concept zooms further. */
    const val PAGE_WIDTH = 1000f
    const val PAGE_HEIGHT = 1414f
    const val MAX_PAGE_HEIGHT = PAGE_HEIGHT * 8
    const val MIN_ZOOM = 1f
    const val MAX_ZOOM = 5f

    /** Room below the page (screen pixels), so its bottom can be scrolled clear of the tools. */
    const val BOTTOM_ROOM = 240f
  }
}
