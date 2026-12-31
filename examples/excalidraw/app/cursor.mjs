// The pointer that shows where the agent works. It lies above the canvas, so the drawing and its file know nothing of it.

const EDGE = 12;
const LABEL = { width: 76, height: 44 };

// Where a hand would end when it draws the shape.
function endOf({ x, y, width = 0, height = 0, points }) {
  const [dx, dy] = points?.at(-1) ?? [width, height];
  return { x: x + dx, y: y + dy };
}

const clamp = (value, max) => Math.min(Math.max(value, EDGE), Math.max(EDGE, max));

/** @param stateNow  gives the editor's state, or nothing when no drawing is open */
export function createCursor(node, stateNow) {
  let at = null;

  // A place outside of the view shows at the nearest edge.
  function show(ms = 0) {
    const state = stateNow();
    if (!state) return;
    const { scrollX, scrollY, width, height, zoom } = state;
    at ??= { x: width / 2 / zoom.value - scrollX, y: height / 2 / zoom.value - scrollY };
    const x = clamp((at.x + scrollX) * zoom.value, width - LABEL.width);
    const y = clamp((at.y + scrollY) * zoom.value, height - LABEL.height);
    node.style.transitionDuration = `${ms}ms`;
    node.style.transform = `translate(${x}px, ${y}px)`;
  }

  return {
    show,
    goTo(element, ms) {
      at = endOf(element);
      show(ms);
    },
    forget: () => (at = null),
  };
}
