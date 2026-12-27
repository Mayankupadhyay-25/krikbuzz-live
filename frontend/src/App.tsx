import { Navigate, Route, Routes } from 'react-router-dom'
import { AuthModal } from './components/AuthModal'
import { AuthProvider } from './context/AuthContext'
import { MatchDashboardPage } from './pages/MatchDashboardPage'

export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/" element={<MatchDashboardPage />} />
        <Route path="/matches/:matchId" element={<MatchDashboardPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <AuthModal />
    </AuthProvider>
  )
}

export default App
