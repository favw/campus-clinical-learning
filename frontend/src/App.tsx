import Layout from './components/Layout'
import OrbPreview from './pages/OrbPreview'
import Practice from './pages/Practice'

const preview = new URLSearchParams(window.location.search).has('orbs')

export default function App() {
  return <Layout>{preview ? <OrbPreview /> : <Practice />}</Layout>
}
