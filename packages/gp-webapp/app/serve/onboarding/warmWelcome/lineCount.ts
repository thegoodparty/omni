// How many lines an element's text takes as it is laid out.
export const lineCount = (element: Element): number => {
  const style = getComputedStyle(element)
  const lineHeight =
    parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.1
  return Math.round(element.getBoundingClientRect().height / lineHeight)
}

// Whether the element has grown wider than the room an ancestor gives it:
// a word too long to wrap pushes its block, and the wrappers that size to
// it, past the sides of the screen. Widths as laid out, so a slide or a
// scale in progress does not change the answer.
export const overflowsSideways = (element: HTMLElement): boolean => {
  for (
    let ancestor = element.parentElement;
    ancestor;
    ancestor = ancestor.parentElement
  ) {
    // A wrapper with no box of its own (`display: contents`) has no width.
    if (ancestor.clientWidth === 0) continue
    const style = getComputedStyle(ancestor)
    const room =
      ancestor.clientWidth -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0)
    if (element.offsetWidth > room + 1) return true
  }
  return false
}
