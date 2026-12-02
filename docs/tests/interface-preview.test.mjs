import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Window } from 'happy-dom'
import { mountPreview } from '../public/interface-preview/scene.mjs'

const viewer = new URL('../public/interface-preview/', import.meta.url)
const scene = () => import(new URL('motion.mjs', viewer))
const box = { left: 25, top: 40, width: 1000, height: 610 }
const desktop = { left: 40, right: 838, top: 55, bottom: 570 }
const phone = { left: 790, right: 1015, top: 139, bottom: 640 }

test('hovering the phone in the overlap keeps it sharp and moves it ahead of the desktop', async () => {
  const { pointOfView, project } = await scene()
  const view = pointOfView(811, 171, box, desktop, phone)
  assert.equal(view.focus, 1)
  const frame = project(view, box)
  assert.equal(frame.phone.blur, 0)
  assert.ok(frame.desktop.blur > 0)
  assert.ok(frame.phone.x > 0 && frame.desktop.x < 0)
  assert.ok(Math.abs(frame.phone.x) > Math.abs(frame.desktop.x))
  const other = project(pointOfView(190, 240, box, desktop, phone), box)
  assert.equal(other.desktop.blur, 0)
  assert.ok(other.phone.blur > 0 && other.phone.x < 0)
})

test('reset restores both sharp layers; reduced motion keeps the camera still on focus changes', async () => {
  const { presets, project, pointOfView } = await scene()
  const zero = { x: 0, y: 0, blur: 0 }
  assert.deepEqual(project(presets.overview, box), { desktop: zero, phone: zero })
  const fixed = project(presets.phone, box, true)
  assert.deepEqual([fixed.desktop.x, fixed.desktop.y, fixed.phone.x, fixed.phone.y], [0, 0, 0, 0])
  assert.ok(fixed.desktop.blur > 0 && fixed.phone.blur === 0)
  const edge = pointOfView(5000, -999, box, desktop, phone)
  assert.deepEqual(edge, { x: 1, y: -1, focus: 0 })
})

function browser(url = 'https://dweb-channel.github.io/4c/interface-preview/') {
  return new Window({
    url,
    settings: {
      disableJavaScriptEvaluation: true,
      disableCSSFileLoading: true,
      disableJavaScriptFileLoading: true,
    },
  })
}

test('device controls, pointer focus and reduced motion operate on the shipped viewer', async () => {
  const win = browser('https://dweb-channel.github.io/4c/interface-preview/?lang=ja')
  try {
    win.document.write(await readFile(new URL('index.html', viewer), 'utf8'))
    const doc = win.document
    const stage = doc.querySelector('.composition')
    // A DOM without a layout engine supplies the three measured screen rectangles here.
    stage.getBoundingClientRect = () => box
    const back = doc.querySelector('[data-layer="desktop"]')
    const front = doc.querySelector('[data-layer="phone"]')
    back.getBoundingClientRect = () => desktop
    front.getBoundingClientRect = () => phone
    const media = new win.EventTarget()
    media.matches = false
    win.matchMedia = () => media
    mountPreview(doc)

    const buttons = Object.fromEntries(
      [...doc.querySelectorAll('[data-view]')].map((b) => [b.dataset.view, b]),
    )
    assert.equal(doc.documentElement.lang, 'ja')
    assert.equal(doc.querySelector('.focus-controls').hidden, false)
    buttons.phone.click()
    assert.equal(buttons.phone.getAttribute('aria-pressed'), 'true')
    assert.equal(front.style.filter, 'none')
    assert.notEqual(back.style.filter, 'none')

    stage.dispatchEvent(
      new win.PointerEvent('pointermove', { pointerType: 'mouse', clientX: 190, clientY: 240 }),
    )
    await new Promise((resolve) => win.requestAnimationFrame(resolve))
    assert.equal(buttons.desktop.getAttribute('aria-pressed'), 'true')
    assert.equal(back.style.filter, 'none')
    stage.dispatchEvent(new win.PointerEvent('pointerleave', { pointerType: 'mouse' }))
    assert.equal(buttons.phone.getAttribute('aria-pressed'), 'true')

    media.matches = true
    media.dispatchEvent(new win.Event('change'))
    assert.equal(front.style.transform, 'translate3d(0px, 0px, 0)')
    stage.dispatchEvent(
      new win.PointerEvent('pointermove', { pointerType: 'mouse', clientX: 190, clientY: 240 }),
    )
    await new Promise((resolve) => win.requestAnimationFrame(resolve))
    assert.equal(buttons.phone.getAttribute('aria-pressed'), 'true')
    buttons.overview.click()
    assert.equal(back.style.filter, 'none')
    assert.equal(front.style.filter, 'none')
  } finally {
    await win.happyDOM.close()
  }
})

test('all three rendered READMEs open the viewer and keep reduced-motion and full-size originals', async () => {
  const { createMarkdownRenderer } = await import('vitepress')
  const md = await createMarkdownRenderer(new URL('../', import.meta.url).pathname)
  const root = new URL('../../', import.meta.url)
  const win = browser()
  try {
    for (const [name, lang] of [
      ['README.md', 'en'],
      ['README.zh-CN.md', 'zh'],
      ['README.ja.md', 'ja'],
    ]) {
      const template = win.document.createElement('template')
      template.innerHTML = md.render(await readFile(new URL(name, root), 'utf8'))
      const cover = template.content.querySelector('a > picture > img')
      assert.ok(cover?.alt, name)
      const url = new URL(cover.closest('a').getAttribute('href'))
      assert.equal(url.origin, 'https://dweb-channel.github.io')
      assert.equal(url.pathname, '/4c/interface-preview/')
      assert.equal(url.searchParams.get('lang') || 'en', lang)
      const still = cover.parentElement.querySelector(
        'source[media="(prefers-reduced-motion: reduce)"]',
      )
      assert.equal(still?.getAttribute('srcset'), 'screenshots/overview.webp')
      assert.ok(template.content.querySelector('a[href="screenshots/overview.webp?raw=1"]'))
      assert.equal(
        (await readFile(new URL(cover.getAttribute('src'), root))).subarray(0, 6).toString(),
        'GIF89a',
      )
    }
    win.document.write(await readFile(new URL('index.html', viewer), 'utf8'))
    for (const device of ['desktop', 'phone']) {
      const img = win.document.querySelector(`[data-layer="${device}"]`)
      const file = await readFile(new URL(img.getAttribute('src'), viewer))
      assert.equal(file.subarray(8, 12).toString(), 'WEBP')
    }
  } finally {
    await win.happyDOM.close()
  }
})
