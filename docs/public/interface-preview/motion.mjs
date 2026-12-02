export const presets = {
  overview: { x: 0, y: 0, focus: 0 },
  desktop: { x: -0.82, y: -0.34, focus: -1 },
  phone: { x: 0.82, y: 0.34, focus: 1 },
}

function inside(x, y, bounds) {
  return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
}

function axis(value, origin, extent) {
  return extent > 0 ? Math.max(-1, Math.min(1, (2 * (value - origin)) / extent - 1)) : 0
}

export function pointOfView(x, y, frame, desktop, phone) {
  return {
    x: axis(x, frame.left, frame.width),
    y: axis(y, frame.top, frame.height),
    focus: inside(x, y, phone) ? 1 : inside(x, y, desktop) ? -1 : 0,
  }
}

export function project(view, frame, reducedMotion = false) {
  const x = reducedMotion ? 0 : view.x * frame.width
  const y = reducedMotion ? 0 : view.y * frame.height
  const blur = Math.min(1.65, frame.width / 690)
  return {
    desktop: { x: x ? -0.008 * x : 0, y: y ? -0.008 * y : 0, blur: Math.max(0, view.focus) * blur },
    phone: { x: 0.022 * x, y: 0.022 * y, blur: Math.max(0, -view.focus) * blur },
  }
}

export function paint(layers, frame) {
  for (const [name, image] of Object.entries(layers)) {
    const { x, y, blur } = frame[name]
    image.style.transform = `translate3d(${x}px, ${y}px, 0)`
    image.style.filter = blur > 0 ? `blur(${blur}px)` : 'none'
  }
}
