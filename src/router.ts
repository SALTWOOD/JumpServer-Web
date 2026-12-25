import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { loadSession } from './lib/auth'
import { loadMeta } from './lib/meta'

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/app' },
  { path: '/login', name: 'login', component: () => import('./pages/LoginPage.vue'), meta: { public: true, title: '登录' } },
  { path: '/setup', name: 'setup', component: () => import('./pages/SetupPage.vue'), meta: { public: true, title: '初始化' } },
  { path: '/invite/:token', name: 'invite', component: () => import('./pages/InvitePage.vue'), meta: { public: true, title: '接受邀请' } },
  {
    path: '/app',
    component: () => import('./AppLayout.vue'),
    meta: { requiresAuth: true },
    children: [
      { path: '', name: 'dashboard', component: () => import('./pages/DashboardPage.vue'), meta: { title: '工作台' } },
      { path: 'resources', name: 'resources', component: () => import('./pages/ResourcesPage.vue'), meta: { title: '资源' } },
      { path: 'resources/:id', name: 'resource-detail', component: () => import('./pages/ResourceDetailPage.vue'), meta: { title: '资源详情' } },
      { path: 'sessions', name: 'sessions', component: () => import('./pages/SessionsPage.vue'), meta: { title: '会话' } },
      { path: 'access', name: 'access', component: () => import('./pages/AccessPage.vue'), meta: { title: '访问控制', admin: true } },
      { path: 'members', name: 'members', component: () => import('./pages/MembersPage.vue'), meta: { title: '成员', admin: true } },
      { path: 'groups', name: 'groups', component: () => import('./pages/GroupsPage.vue'), meta: { title: '分组', admin: true } },
      { path: 'audit', name: 'audit', component: () => import('./pages/AuditPage.vue'), meta: { title: '审计日志', admin: true } },
      { path: 'settings', name: 'settings', component: () => import('./pages/SettingsPage.vue'), meta: { title: '系统设置', admin: true } },
    ],
  },
  {
    path: '/workspace/:id/:mode(terminal|files|sql|web)',
    name: 'workspace',
    component: () => import('./pages/WorkspacePage.vue'),
    meta: { requiresAuth: true, title: '会话工作区' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/app' },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(_to, _from, saved) {
    return saved || { top: 0 }
  },
})

router.beforeEach(async (to) => {
  const [meta, user] = await Promise.all([loadMeta(), loadSession()])

  if (meta?.needsSetup) {
    if (to.path !== '/setup') return { path: '/setup' }
    return true
  }
  if (to.path === '/setup') return { path: user ? '/app' : '/login' }

  if (to.meta.requiresAuth && !user) {
    const next = to.fullPath && to.fullPath !== '/app' ? to.fullPath : undefined
    return { path: '/login', query: next ? { next } : undefined }
  }
  if (to.path === '/login' && user) {
    const next = typeof to.query.next === 'string' && to.query.next.startsWith('/') ? to.query.next : '/app'
    return { path: next }
  }
  if (to.meta.admin && user?.role !== 'admin') return { path: '/app' }
  return true
})

router.afterEach((to) => {
  const title = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = title ? `${title} · Jump` : 'Jump · 安全跳板控制台'
})

export default router
