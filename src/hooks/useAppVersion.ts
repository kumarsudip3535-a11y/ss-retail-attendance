import { useEffect, useState } from 'react'
import { isNativeAndroid } from '@/services/platform'

export const RELEASES = 'https://raw.githubusercontent.com/kumarsudip3535-a11y/ss-retail-attendance/main/android-releases'
/** APK build number; 0 on the website. */
export const INSTALLED_BUILD = isNativeAndroid() ? Number(import.meta.env.VITE_APP_BUILD ?? 0) : 0

/** Newest published APK build, or 0 while unknown (offline, or on the website). */
export function useLatestBuild(): number {
  const [latest, setLatest] = useState(0)

  useEffect(() => {
    if (!INSTALLED_BUILD) return
    function check() {
      if (document.visibilityState !== 'visible') return
      fetch(`${RELEASES}/version.json?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) })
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

  return latest
}
