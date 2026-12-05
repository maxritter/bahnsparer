import { createRoot } from 'react-dom/client'
import { Onboarding } from '../../src/components/Onboarding.js'
import type { BackgroundPlatform } from '../../src/lib/background-settings.js'
import type { PermissionState } from '../../src/lib/notifications.js'
import '../../src/styles.css'

const params = new URLSearchParams(globalThis.location.search)
const platform = (params.get('platform') ?? 'android') as BackgroundPlatform
const permission = (params.get('permission') ?? 'prompt') as PermissionState
const powerSaveMode = params.get('powerSaveMode') === 'true'

if (params.get('largeText') === 'true') {
	document.documentElement.style.setProperty('--native-text-size', '32px')
}

createRoot(document.getElementById('root')!).render(
	<Onboarding
		background={{ platform, state: 'available', powerSaveMode }}
		permission={permission}
		onRequestPermission={async () => permission}
		onOpenSettings={async () => true}
		onDone={() => undefined}
	/>,
)
