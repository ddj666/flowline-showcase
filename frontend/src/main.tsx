import zhCN from 'antd/locale/zh_CN'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ConfigProvider } from 'antd'
import 'antd/dist/reset.css'
import '@/styles/tokens.css'
import '@/styles/base.css'
import { QueryClientProvider } from '@tanstack/react-query'
import AppRouter from '@/app/router/app-routes'
import { queryClient } from '@/shared/query/client'
import '@/styles/index.css'
import { appTheme } from '@/app/theme'
import { watchRouteAssets } from '@/shared/navigation/route-assets'

watchRouteAssets()
const root = createRoot(document.getElementById('root')!)
root.render(
  <StrictMode>
    <ConfigProvider locale={zhCN} theme={appTheme}>
      <QueryClientProvider client={queryClient}>
        <AppRouter />
      </QueryClientProvider>
    </ConfigProvider>
  </StrictMode>,
)
