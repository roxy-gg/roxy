import { memo } from 'react'
import { Sidebar } from '../components/Sidebar'
import { ChatView } from '../components/ChatView'
import { HostedChat } from '../components/HostedProjects'
import { useHosting } from '../lib/hosting'
import { BackgroundFrame } from '../components/BackgroundFrame'

function Chat(): JSX.Element {
  const hosted = useHosting((s) => s.active)
  return (
    <BackgroundFrame>
      <Sidebar />
      {hosted ? <HostedChat key={hosted.host.id + hosted.session} target={hosted} /> : <ChatView />}
    </BackgroundFrame>
  )
}

/* App keeps this route mounted behind secondary screens. Without memo, every
   location change would still walk the expensive transcript even though the
   component instance survived; Chat has no props, so only its own store
   subscriptions should make it render. */
export default memo(Chat)
