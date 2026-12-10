// Capture only styled graph primitives. Build XML from data rather than cloning the workbench DOM.
const namespace = 'http://www.w3.org/2000/svg'
const blockedPaint = /url\s*\(/i
const paint = (value: string, fallback = 'none') => value && !blockedPaint.test(value) ? value : fallback
const px = (value: number) => Number(value.toFixed(2))

type Point = { x: number; y: number }
type Box = Point & { width: number; height: number }
type Text = Point & { value: string; fill: string; family: string; size: number; weight: string }
type Card = Box & {
  label: string; parts: Text[]; color: string; border: string; accent: string
  strokeWidth: number; radius: number; opacity: number; dashed: boolean; outline: string; impact?: string
}
type Edge = {
  path: string; title: string; transform: number[]; color: string
  width: string; opacity: string; dash: string; arrow: boolean
}
export type ViewportScene = { width: number; height: number; background: string; edges: Edge[]; cards: Card[] }

function svgElement(name: string, attributes: Record<string, string | number> = {}, value?: string) {
  const node = document.createElementNS(namespace, name)
  for (const [key, attribute] of Object.entries(attributes)) node.setAttribute(key, String(attribute))
  if (value !== undefined) node.textContent = value
  return node
}

export function serializeViewport(scene: ViewportScene) {
  const { width, height } = scene
  const root = svgElement('svg', { width, height, viewBox: '0 0 ' + width + ' ' + height, overflow: 'hidden', role: 'img' })
  root.append(svgElement('title', {}, 'Vector graph viewport'))
  root.append(svgElement('rect', { width, height, fill: paint(scene.background, '#0B0E14') }))
  const definitions = svgElement('defs')
  const markers = new Map<string, string>()
  root.append(definitions)

  for (const edge of scene.edges) {
    const color = paint(edge.color)
    const attributes: Record<string, string | number> = {
      d: edge.path, transform: 'matrix(' + edge.transform.join(' ') + ')', fill: 'none',
      stroke: color, 'stroke-width': edge.width, 'stroke-dasharray': edge.dash, opacity: edge.opacity,
    }
    if (edge.arrow) {
      let marker = markers.get(color)
      if (!marker) {
        marker = 'arrow-' + (markers.size + 1)
        markers.set(color, marker)
        const shape = svgElement('marker', { id: marker, viewBox: '0 0 10 10', refX: 9, refY: 5,
          markerWidth: 11, markerHeight: 11, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' })
        shape.append(svgElement('path', { d: 'M 0 1 L 10 5 L 0 9 Z', fill: color }))
        definitions.append(shape)
      }
      attributes['marker-end'] = 'url(#' + marker + ')'
    }
    const path = svgElement('path', attributes)
    path.append(svgElement('title', {}, edge.title))
    root.append(path)
  }

  for (const card of scene.cards) {
    const { x, y, width: w, height: h, radius } = card
    const group = svgElement('g', { opacity: card.opacity })
    group.append(svgElement('title', {}, card.label))
    if (card.outline !== 'none') group.append(svgElement('rect', {
      x: x - 2, y: y - 2, width: w + 4, height: h + 4, rx: radius + 2, fill: 'none', stroke: paint(card.outline),
    }))
    group.append(svgElement('rect', { x, y, width: w, height: h, rx: radius, fill: paint(card.color),
      stroke: paint(card.border), 'stroke-width': card.strokeWidth, 'stroke-dasharray': card.dashed ? '4 3' : 'none' }))
    group.append(svgElement('path', { d: 'M ' + x + ' ' + (y + radius) + ' v ' + Math.max(0, h - 2 * radius),
      stroke: paint(card.accent), 'stroke-width': Math.max(1, card.strokeWidth * 3), fill: 'none' }))
    if (card.impact) group.append(svgElement('path', {
      d: 'M ' + (x + radius) + ' ' + (y + h - 2) + ' h ' + Math.max(0, w - 2 * radius),
      stroke: paint(card.impact), 'stroke-width': card.strokeWidth, fill: 'none',
    }))
    for (const text of card.parts) group.append(svgElement('text', {
      x: text.x, y: text.y, fill: paint(text.fill), 'font-family': text.family,
      'font-size': text.size, 'font-weight': text.weight, 'xml:space': 'preserve',
    }, text.value))
    root.append(group)
  }

  return new XMLSerializer().serializeToString(root)
}

function intersects(box: DOMRect, viewport: DOMRect) {
  return box.left <= viewport.right && box.right >= viewport.left &&
    box.top <= viewport.bottom && box.bottom >= viewport.top
}

function renderedText(element: Element, viewport: DOMRect, zoom: number) {
  const parts: Text[] = []
  const iterator = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let node = iterator.nextNode(); node; node = iterator.nextNode()) {
    const parent = node.parentElement
    if (!parent || parent.closest('svg')) continue
    const style = getComputedStyle(parent)
    if (style.visibility === 'hidden' || style.display === 'none') continue
    const value = node.textContent ?? ''
    let line: Text | undefined
    let top: number | undefined
    for (const [index, character] of Array.from(value.matchAll(/./gu), (result) => [result.index, result[0]] as const)) {
      range.setStart(node, index)
      range.setEnd(node, index + character.length)
      const rect = range.getBoundingClientRect()
      if (!rect.height || (!line && !character.trim())) continue
      if (!line || top !== rect.top) {
        const size = parseFloat(style.fontSize) * zoom
        top = rect.top
        line = { x: px(rect.left - viewport.left), y: px(rect.bottom - viewport.top - size * 0.19),
          value: '', fill: style.color, family: style.fontFamily, size: px(size), weight: style.fontWeight }
        parts.push(line)
      }
      line.value += character
    }
  }
  return parts
}

export function captureViewport(viewport: HTMLElement): ViewportScene {
  const bounds = viewport.getBoundingClientRect()
  const cards: Card[] = []
  for (const card of viewport.querySelectorAll<HTMLElement>('.react-flow__node .skill-node')) {
    const area = card.getBoundingClientRect()
    const style = getComputedStyle(card)
    if (!area.width || !area.height || style.visibility === 'hidden' || !intersects(area, bounds)) continue
    const zoom = area.width / card.offsetWidth || 1
    const labels = card.querySelectorAll('.node-label, .node-complexity, .node-states > span')
    cards.push({
      x: px(area.left - bounds.left), y: px(area.top - bounds.top), width: px(area.width), height: px(area.height),
      label: card.querySelector('.node-label')?.getAttribute('title') ?? '', parts: [...labels].flatMap((label) =>
        renderedText(label, bounds, zoom)),
      color: style.backgroundColor, border: style.borderTopColor, accent: style.borderInlineStartColor,
      strokeWidth: Math.max(0.5, parseFloat(style.borderTopWidth) * zoom), radius: px(parseFloat(style.borderRadius) * zoom),
      opacity: Number(style.opacity), dashed: style.borderTopStyle === 'dashed' || style.borderBottomStyle === 'dashed',
      outline: style.outlineStyle === 'none' ? 'none' : style.outlineColor,
      impact: style.borderBottomStyle === 'double' ? style.borderBottomColor : undefined,
    })
  }

  const edges: Edge[] = []
  for (const path of viewport.querySelectorAll<SVGPathElement>('path.react-flow__edge-path')) {
    const matrix = path.getScreenCTM()
    const data = path.getAttribute('d')
    if (!matrix || !data || !intersects(path.getBoundingClientRect(), bounds)) continue
    const style = getComputedStyle(path)
    if (style.visibility === 'hidden' || style.display === 'none') continue
    edges.push({
      path: data, title: path.parentElement?.querySelector('title')?.textContent ?? '', color: style.stroke,
      transform: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e - bounds.left, matrix.f - bounds.top].map(px),
      width: style.strokeWidth, opacity: style.opacity, dash: style.strokeDasharray,
      arrow: Boolean(path.getAttribute('marker-end')),
    })
  }
  return { width: Math.round(bounds.width), height: Math.round(bounds.height), background: '#0B0E14', cards, edges }
}
