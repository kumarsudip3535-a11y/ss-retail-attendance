import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { collection, deleteDoc, doc, getDocs, orderBy, query, where } from 'firebase/firestore'
import { getFirebaseDb } from '@/services/firebase'
import { getAllEmployees } from '@/services/employeeService'
import DashboardHeader from '@/components/DashboardHeader'
import AdminNavTabs from '@/components/AdminNavTabs'

/** One document in `expenses`, written by the Telegram bot. */
interface Expense {
  id: string
  employeeId: string
  amount: number
  category: string
  dateKey: string
}

export default function AdminExpensesPage() {
  const now = new Date()
  const [period, setPeriod] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
  const [rows, setRows] = useState<Expense[]>([])
  const [names, setNames] = useState<Map<string, string>>(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    const q = query(
      collection(getFirebaseDb(), 'expenses'),
      where('dateKey', '>=', `${period}-01`),
      where('dateKey', '<=', `${period}-31`),
      orderBy('dateKey', 'desc')
    )
    Promise.all([getDocs(q), getAllEmployees()])
      .then(([snapshot, employees]) => {
        if (cancelled) return
        setRows(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Expense, 'id'>) })))
        setNames(new Map(employees.map((e) => [e.id, e.name])))
      })
      .catch((err) => {
        console.error('[AdminExpensesPage] Failed to load expenses:', err)
        if (!cancelled) setError('Something went wrong loading expenses.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [period])

  async function handleDelete(row: Expense) {
    if (!window.confirm(`Delete ${row.category} ₹${row.amount} for ${names.get(row.employeeId) ?? 'this employee'}?`)) return
    try {
      await deleteDoc(doc(getFirebaseDb(), 'expenses', row.id))
      setRows((current) => current.filter((r) => r.id !== row.id))
    } catch (err) {
      console.error('[AdminExpensesPage] Delete failed:', err)
      toast.error('Could not delete. Please try again.')
    }
  }

  const total = rows.reduce((sum, r) => sum + r.amount, 0)

  return (
    <div className="app-shell">
      <DashboardHeader />
      <AdminNavTabs />
      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 pb-24 sm:pb-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-800">Expenses</h1>
            <p className="text-sm text-slate-400">Petrol, food and other expenses entered through Telegram.</p>
          </div>
          <input
            type="month"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
          />
        </div>

        {error && <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-600">{error}</div>}

        <div className="card-3d rounded-2xl bg-white shadow-sm border border-slate-200 p-6 overflow-x-auto">
          {loading && <p className="text-sm text-slate-400 text-center py-8">Loading…</p>}
          {!loading && !error && rows.length === 0 && (
            <p className="text-sm text-slate-400 text-center py-8">No expenses in this month.</p>
          )}
          {!loading && !error && rows.length > 0 && (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-400 border-b border-slate-200">
                  <th className="pb-2 font-medium">Date</th>
                  <th className="pb-2 font-medium">Employee</th>
                  <th className="pb-2 font-medium">Type</th>
                  <th className="pb-2 font-medium">Amount</th>
                  <th className="pb-2 font-medium"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b border-slate-100">
                    <td className="py-2.5 text-slate-700">{row.dateKey.split('-').reverse().join('/')}</td>
                    <td className="py-2.5 text-slate-800 font-medium">{names.get(row.employeeId) ?? 'Unknown'}</td>
                    <td className="py-2.5 text-slate-700 capitalize">{row.category}</td>
                    <td className="py-2.5 text-slate-800">₹{row.amount.toFixed(2)}</td>
                    <td className="py-2.5 text-right">
                      <button onClick={() => handleDelete(row)} className="text-xs font-medium text-red-600 hover:underline">
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3} className="pt-3 font-semibold text-slate-800">Total</td>
                  <td colSpan={2} className="pt-3 font-semibold text-slate-800">₹{total.toFixed(2)}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      </main>
    </div>
  )
}
