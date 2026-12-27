import { INSTALLED_BUILD, useLatestBuild } from '@/hooks/useAppVersion'

/** Android app: "Version 21 (latest)". Website: when this copy was built. */
export default function AppVersion() {
  const latest = useLatestBuild()

  if (INSTALLED_BUILD) {
    const state = !latest ? '' : latest > INSTALLED_BUILD ? ' (update available)' : ' (latest)'
    return <span>Version {INSTALLED_BUILD}{state}</span>
  }

  const built = new Date(__BUILD_TIME__).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata',
  })
  return <span>Updated {built}</span>
}
