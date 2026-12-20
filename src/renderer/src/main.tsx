import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'
import { getState } from './store'
import * as ops from './ops'

// acceso para pruebas automatizadas y depuración (F12)
;(window as any).__editor = { getState, ops }

createRoot(document.getElementById('root')!).render(<App />)
