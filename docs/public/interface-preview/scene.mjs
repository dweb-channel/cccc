import { paint, pointOfView, presets, project } from './motion.mjs'

const translations = {
  en: {
    hint: 'Move your pointer or drag across the image to shift perspective and focus.',
    reduced: 'Choose a device to change focus with the camera held still.',
  },
  zh: {
    guide: 'Web UI 指南',
    title: '桌面与手机',
    hint: '移动鼠标或在图片上横向拖动，查看不同视角和焦点。',
    reduced: '已启用减少动态效果。选择桌面或手机可切换焦点。',
    focus: '焦点',
    overview: '全景',
    desktop: '桌面',
    phone: '手机',
    original: '查看原图',
    scene: '桌面和手机上的 CCCC 工作界面',
    home: 'CCCC 文档',
  },
  ja: {
    guide: 'Web UI ガイド',
    title: 'デスクトップとモバイル',
    hint: 'ポインターを動かすか、画像を横にドラッグして視点とピントを変えてください。',
    reduced: '視点を固定しています。ボタンでピントを切り替えられます。',
    focus: 'フォーカス',
    overview: '全体',
    desktop: 'デスクトップ',
    phone: 'スマートフォン',
    original: '原寸で表示',
    scene: 'デスクトップとスマートフォンの CCCC 画面',
    home: 'CCCC ドキュメント',
  },
}
export function mountPreview(document) {
  const window = document.defaultView
  const scene = document.querySelector('.composition')
  const layers = {
    desktop: scene.querySelector('[data-layer="desktop"]'),
    phone: scene.querySelector('[data-layer="phone"]'),
  }
  const hint = document.querySelector('.hint')
  const controls = document.querySelector('.focus-controls')
  const buttons = [...controls.querySelectorAll('[data-view]')]
  const language = (
    new URLSearchParams(window.location.search).get('lang') || document.documentElement.lang
  ).split('-')[0]
  const copy = Object.hasOwn(translations, language) ? translations[language] : translations.en
  if (copy.title) {
    document.documentElement.lang = language
    document.title = copy.title + ' · CCCC'
    scene.setAttribute('aria-label', copy.scene)
    document.querySelector('.wordmark').setAttribute('aria-label', copy.home)
    for (const element of document.querySelectorAll('[data-copy]'))
      element.textContent = copy[element.dataset.copy]
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let resting = 'overview'
  let pending = 0

  function show(view, bounds = scene.getBoundingClientRect()) {
    paint(layers, project(view, bounds, reduced.matches))
    const focused = view.focus > 0 ? 'phone' : view.focus < 0 ? 'desktop' : 'overview'
    for (const button of buttons)
      button.setAttribute('aria-pressed', String(button.dataset.view === focused))
  }

  function reset() {
    window.cancelAnimationFrame(pending)
    show(presets[resting])
  }
  function follow(event) {
    if (
      reduced.matches ||
      (event.pointerType === 'touch' && !event.buttons && event.type !== 'pointerdown')
    )
      return
    window.cancelAnimationFrame(pending)
    pending = window.requestAnimationFrame(() => {
      const bounds = scene.getBoundingClientRect()
      show(
        pointOfView(
          event.clientX,
          event.clientY,
          bounds,
          layers.desktop.getBoundingClientRect(),
          layers.phone.getBoundingClientRect(),
        ),
        bounds,
      )
    })
  }
  for (const button of buttons)
    button.addEventListener('click', () => {
      resting = button.dataset.view
      reset()
    })
  scene.addEventListener('pointerdown', follow)
  scene.addEventListener('pointermove', follow)
  scene.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch') reset()
  })
  scene.addEventListener('pointercancel', reset)
  function motionPreference() {
    hint.textContent = reduced.matches ? copy.reduced : copy.hint
    reset()
  }
  reduced.addEventListener('change', motionPreference)
  window.addEventListener('resize', reset)
  motionPreference()
  hint.hidden = controls.hidden = false
}

if (typeof document !== 'undefined') mountPreview(document)
