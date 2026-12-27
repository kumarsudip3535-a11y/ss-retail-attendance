import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { AuthProvider } from '@/context/AuthContext'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import ProtectedRoute from '@/components/ProtectedRoute'
import Background3D from '@/components/Background3D'
import TiltController from '@/components/TiltController'
import UpdatePrompt from '@/components/UpdatePrompt'
import LoginPage from '@/pages/LoginPage'

// Each page is its own download, fetched only when opened (keeps first load small on mobile data).
const EmployeeDashboardPage = lazy(() => import('@/pages/EmployeeDashboardPage'))
const AdminDashboardPage = lazy(() => import('@/pages/AdminDashboardPage'))
const ProfilePage = lazy(() => import('@/pages/ProfilePage'))
const AttendanceHistoryPage = lazy(() => import('@/pages/AttendanceHistoryPage'))
const EmployeeManagementPage = lazy(() => import('@/pages/EmployeeManagementPage'))
const ReportsPage = lazy(() => import('@/pages/ReportsPage'))
const AdminSettingsPage = lazy(() => import('@/pages/AdminSettingsPage'))
const AdminLiveTrackingPage = lazy(() => import('@/pages/AdminLiveTrackingPage'))
const RouteReplayPage = lazy(() => import('@/pages/RouteReplayPage'))
const VehicleManagementPage = lazy(() => import('@/pages/VehicleManagementPage'))
const TravelClaimPage = lazy(() => import('@/pages/TravelClaimPage'))
const AdminClaimsQueuePage = lazy(() => import('@/pages/AdminClaimsQueuePage'))
const AdminPayrollPage = lazy(() => import('@/pages/AdminPayrollPage'))
const AdminExpensesPage = lazy(() => import('@/pages/AdminExpensesPage'))
const TravelReportsPage = lazy(() => import('@/pages/TravelReportsPage'))
const DataReviewQueuePage = lazy(() => import('@/pages/DataReviewQueuePage'))

function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AuthProvider>
          {/* 3D animated backdrop + pointer-driven card tilt (see index.css "3D animated UI layer"). */}
          <Background3D />
          <TiltController />
          <Toaster position="top-center" />
          <UpdatePrompt />
          <Suspense
            fallback={
              <div className="flex min-h-screen items-center justify-center" role="status" aria-label="Loading">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-slate-200 border-t-brand-600" />
              </div>
            }
          >
          <Routes>
            <Route path="/login" element={<LoginPage />} />

            <Route
              path="/dashboard"
              element={
                <ProtectedRoute requiredRole="employee">
                  <EmployeeDashboardPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin"
              element={
                <ProtectedRoute requiredRole="admin">
                  <AdminDashboardPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/employees"
              element={
                <ProtectedRoute requiredRole="admin">
                  <EmployeeManagementPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/live-tracking"
              element={
                <ProtectedRoute requiredRole="admin">
                  <AdminLiveTrackingPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/vehicles"
              element={
                <ProtectedRoute requiredRole="admin">
                  <VehicleManagementPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/claims"
              element={
                <ProtectedRoute requiredRole="admin">
                  <AdminClaimsQueuePage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/payroll"
              element={
                <ProtectedRoute requiredRole="admin">
                  <AdminPayrollPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/expenses"
              element={
                <ProtectedRoute requiredRole="admin">
                  <AdminExpensesPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/travel-reports"
              element={
                <ProtectedRoute requiredRole="admin">
                  <TravelReportsPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/data-review"
              element={
                <ProtectedRoute requiredRole="admin">
                  <DataReviewQueuePage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/reports"
              element={
                <ProtectedRoute requiredRole="admin">
                  <ReportsPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/admin/settings"
              element={
                <ProtectedRoute requiredRole="admin">
                  <AdminSettingsPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/profile"
              element={
                <ProtectedRoute requiredRole="employee">
                  <ProfilePage />
                </ProtectedRoute>
              }
            />

            <Route
              path="/attendance"
              element={
                <ProtectedRoute requiredRole="employee">
                  <AttendanceHistoryPage />
                </ProtectedRoute>
              }
            />

            {/* No requiredRole: both employees and admins can reach this
                route. Real authorization is Firestore rules (isSelf ||
                isAdmin) on the underlying trackingSessions/locationPoints
                reads, same pattern as everywhere else in this app. */}
            <Route
              path="/replay/:employeeId/:attendanceLogId"
              element={
                <ProtectedRoute>
                  <RouteReplayPage />
                </ProtectedRoute>
              }
            />

            {/* Phase T9: same no-requiredRole pattern as /replay above —
                the employee's own claim vs. an admin's review view is
                decided inside TravelClaimPage itself (viewerIsAdmin), and
                real authorization is the travelClaims Firestore rules
                (isSelf || isAdmin). */}
            <Route
              path="/claim/:employeeId/:attendanceLogId"
              element={
                <ProtectedRoute>
                  <TravelClaimPage />
                </ProtectedRoute>
              }
            />

            <Route path="/" element={<Navigate to="/login" replace />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
          </Suspense>
        </AuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
  )
}

export default App
