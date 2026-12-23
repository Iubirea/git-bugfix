import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { App } from './App'
import './styles/tokens.css'
import './styles/shell.css'
import './styles/bugfix.css'
import './styles/conversation.css'
import './styles/diff.css'

interface ErrorBoundaryState {
  error: Error | null
}

class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  override render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, maxWidth: 640, margin: '48px auto', background: '#fff', borderRadius: 12 }}>
          <h2 style={{ marginTop: 0, color: '#be3149' }}>界面渲染异常</h2>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{this.state.error.message}</pre>
          <button type="button" className="bf-btn bf-btn-primary" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
    },
  },
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </AppErrorBoundary>
  </React.StrictMode>,
)
