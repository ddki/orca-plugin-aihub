import { coreRoutes } from './routes-core'
import { fileRoutes } from './routes-files'
import { platformRoutes } from './routes-platform'
import { sessionRoutes } from './routes-sessions'
import type { RouteDef } from './route-types'

export const allRoutes: RouteDef[] = [
  ...coreRoutes,
  ...sessionRoutes,
  ...fileRoutes,
  ...platformRoutes
]
