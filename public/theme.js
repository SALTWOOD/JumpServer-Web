(function () {
  try {
    var t = localStorage.getItem('jump-theme') || 'dark'
    document.documentElement.classList.toggle('dark', t !== 'light')
    document.documentElement.classList.toggle('light', t === 'light')
  } catch (e) {
    document.documentElement.classList.add('dark')
  }
})()
