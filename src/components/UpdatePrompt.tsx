import { useState } from 'react'
import { createPortal } from 'react-dom'
import { INSTALLED_BUILD, RELEASES, useLatestBuild } from '@/hooks/useAppVersion'

/** Android app only: offers the newer APK. The website updates by itself. */
export default function UpdatePrompt() {
  const latest = useLatestBuild()
  const [dismissed, setDismissed] = useState(false)

  if (dismissed || latest <= INSTALLED_BUILD) return null

  // Rendered on <body>: "#root > *" in index.css would override position: fixed.
  return createPortal(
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
    </div>,
    document.body
  )
}
