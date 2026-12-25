import { createApp } from 'vue'
import '@fontsource-variable/manrope'
import '@fontsource-variable/jetbrains-mono'
import '@xterm/xterm/css/xterm.css'
import './style.css'
import App from './App.vue'
import router from './router'
import { initTheme } from './lib/theme'

initTheme()

const app = createApp(App)
app.use(router)
app.mount('#app')
