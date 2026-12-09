export async function exportGraph(viewport: HTMLElement, format: 'svg' | 'png') {
  const { toSvg, toPng } = await import('html-to-image')
  const options = { backgroundColor: '#0B0E14', skipFonts: true }
  const url = format === 'svg' ? await toSvg(viewport, options) : await toPng(viewport, options)
  const link = document.createElement('a')
  link.href = url
  link.download = 'aura-codeviz.' + format
  link.click()
}
