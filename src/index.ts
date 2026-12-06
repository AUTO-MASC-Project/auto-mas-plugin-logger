import { ui, type Feature, type FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { SystemLogs } from './lib/system-logs.ts'

declare module 'cordis' {
  interface Context {
    'mas.logs': SystemLogs
    'mas.runtime-control': {
      canRestart(actor?: { role: 'admin' | 'user' }): boolean
      restart(actor?: { role: 'admin' | 'user' }): { message: string }
    }
  }
}

export default function createFeature({ publishLogs }: FeatureRuntime): Feature {
  return { id: 'logger', name: '系统日志', description: '在 WebUI 实时查看 Cordis Loader、热重载与插件日志',
    component: { inject: ['mas.ui', 'mas.runtime-control'], provide: ['mas.logs'], apply(ctx) {
      const logs = new SystemLogs(publishLogs)
      logs.attach(ctx)
      ctx.provide('mas.logs', logs)
      const control = ctx.get('mas.runtime-control')!
      const access = { capability: 'system.manage', delegatedRead: { queries: ['logger.entries'] }, queries: {} } as const
      ui(ctx).scope(ctx, {
        id: 'logger', path: '/logs', view: 'builtin:logger', icon: 'logger',
        title: '系统日志', description: '查看 Cordis 后端和插件的实时日志。', components: [],
      }, { 'logger.entries': (input, actor) => ({ ...logs.read(input), canRestart: control.canRestart(actor) }) }, {
        'logger.restart': (input, actor) => {
          if (input.confirmed !== true) throw new Error('请确认重启 Runtime')
          return control.restart(actor)
        },
      }, access)
    } },
  }
}
