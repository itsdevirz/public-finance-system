import './index.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { installDownloadTracking } from './lib/downloadLogger.js'

// 🌟 الزام افتا (بند ۱۵): فعال‌سازی ثبت‌نشان دریافت خروجی PDF/CSV در سراسر سامانه
installDownloadTracking()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode><App /></React.StrictMode>
)
