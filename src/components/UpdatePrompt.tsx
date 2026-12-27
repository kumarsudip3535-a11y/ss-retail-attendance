import { useEffect, useState } from 'react'
import { isNativeAndroid } from '@/services/platform'

const RELEASES = 'https://raw.githubusercontent.com/kumarsudip3535-a11y/ss-retail-attendance/main/android-releases'
const INSTALLED_BUILD = Number(import.meta.env.VITE_APP_BUILD ?? 0)

/** Android app only: offers the newer APK. The website updates by itself. */
export default function UpdatePrompt() {
  const [latest, setLatest] = useState(0)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (!isNativeAndroid() || !INSTALLED_BUILD) return
    function check() {
      if (document.visibilityState !== 'visible') return
      fetch(`${RELEASES}/version.json?t=${Date.now()}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (typeof data?.build === 'number') setLatest(data.build)
        })
        .catch(() => {}) // offline: try again next time the app is opened
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [])

  if (dismissed || latest <= INSTALLED_BUILD) return null

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/50 px-6">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-xl">
        <h2 className="text-lg font-semibold text-slate-800">New version available</h2>
        <p className="mt-2 text-sm text-slate-500">Tap Update, then open the downloaded file and tap Install.</p>
        <a
          href={`${RELEASES}/ss-retail-attendance.apk`}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-4 block rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white"
        >
          Update
        </a>
        <button onClick={() => setDismissed(true)} className="mt-3 text-sm text-slate-400">
          Later
        </button>
      </div>
    </div>
  )
}
