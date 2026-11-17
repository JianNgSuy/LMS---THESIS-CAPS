import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import './workbench.css'
import './fluent.css'
import './usability.css'
class AppBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = {failed: false}
  static getDerivedStateFromError() { return {failed: true} }
  render() {
    if (this.state.failed) return <main className="empty-state m-6" role="alert"><h3>Unable to display the workspace</h3><p>Reload the page to start again. Saved laboratory records are kept in the database.</p><button className="mt-4 rounded bg-[#006a4e] px-4 py-2 text-white" onClick={() => window.location.reload()}>Reload workspace</button></main>
    return this.props.children
  }
}
createRoot(document.getElementById('root')!).render(<StrictMode><AppBoundary><App /></AppBoundary></StrictMode>)
