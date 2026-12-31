import path from "path";
import fs from "fs";
import http from "node:http";
import https from "node:https";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// ── نمایش درست متن فارسی در کنسول ویندوز ──
// برخی ترمینال‌های ویندوز موتور «دوجهته» (BiDi) ندارند و متن فارسی را برعکس نشان می‌دهند.
// این تابع خطوط فارسی را به «ترتیب بصری» برمی‌گرداند؛ خطوط انگلیسی دست‌نخورده می‌مانند.
const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR_RE = /[0-9A-Za-z\u0660-\u0669\u06F0-\u06F9]/;
function fa(message) {
  if (process.platform !== "win32") return message;
  // فقط روی کنسول واقعی تبدیل می‌شود؛ هنگام هدایت به فایل، متن اصلی دست‌نخورده می‌ماند.
  if (!process.stdout.isTTY && !process.stderr.isTTY) return message;
  return message
    .split("\n")
    .map((line) => {
      if (!RTL_RE.test(line)) return line;
      const lead = (line.match(/^[ \t]+/) || [""])[0];
      const body = line.slice(lead.length);
      const runs = [];
      for (const ch of body) {
        const cls = RTL_RE.test(ch) ? "R" : LTR_RE.test(ch) ? "L" : "N";
        const last = runs[runs.length - 1];
        if (last && (cls === "N" || last.cls === cls)) last.t += ch;
        else runs.push({ cls, t: ch });
      }
      runs.reverse();
      return lead + runs.map((r) => (r.cls === "R" ? Array.from(r.t).reverse().join("") : r.t)).join("");
    })
    .join("\n");
}

// 🌟 الزام افتا (بند ۵): تمام ارتباطات محصول باید بر بستر HTTPS باشد.
// در محیط توسعه، هم سرور فرانت‌اند روی HTTPS بالا می‌آید و هم پروکسی «/api» به بک‌اند
// امن وصل می‌شود؛ بنابراین مرورگر همهٔ درخواست‌ها را «هم‌مبدأ و امن» می‌بیند و هیچ
// درخواست HTTP یا محتوای مختلطی صادر نمی‌شود (کوکی‌های SameSite=Strict هم درست کار می‌کنند).

// سخت‌سازی TLS با رمزنگاری خم‌بیضوی (ECDHE)، خم‌های NIST و ترتیب رمز توسط سرور
const tlsHardening = {
  minVersion: "TLSv1.2",
  honorCipherOrder: true,
  ecdhCurve: "P-256:P-384:P-521",
  ciphers: [
    "ECDHE-ECDSA-AES256-GCM-SHA384",
    "ECDHE-ECDSA-AES128-GCM-SHA256",
    "ECDHE-RSA-AES256-GCM-SHA384",
    "ECDHE-RSA-AES128-GCM-SHA256",
    "ECDHE-ECDSA-CHACHA20-POLY1305",
    "ECDHE-RSA-CHACHA20-POLY1305",
  ].join(":"),
};

// مسیر پیش‌فرض گواهی بک‌اند؛ اگر اپراتور آن را ساخته باشد، فرانت‌اند هم روی همان HTTPS می‌آید.
const defaultBackendPfx = path.resolve(__dirname, "../backend/certs/server.pfx");

function loadHttpsOptions() {
  const keyFile = process.env.VITE_HTTPS_KEY_FILE;
  const certFile = process.env.VITE_HTTPS_CERT_FILE;
  if (keyFile && certFile && fs.existsSync(keyFile) && fs.existsSync(certFile)) {
    return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile), ...tlsHardening };
  }
  const pfxFile = process.env.VITE_HTTPS_PFX_FILE || defaultBackendPfx;
  if (fs.existsSync(pfxFile)) {
    return {
      pfx: fs.readFileSync(pfxFile),
      passphrase: process.env.VITE_HTTPS_PFX_PASSPHRASE || "changeit",
      ...tlsHardening,
    };
  }
  return undefined;
}

const httpsConfig = loadHttpsOptions();
const backendTlsEnabled = Boolean(httpsConfig);

// 🌟 الزام افتا (مورد ۱۵): سرآیندهای امنیتی روی پاسخ‌های سرور وب محصول (فرانت‌اند).
// HSTS تنها زمانی ارسال می‌شود که سرور وب روی HTTPS بالا آمده باشد (طبق RFC 6797).
const webSecurityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "geolocation=(), camera=(), microphone=(), payment=()",
  ...(backendTlsEnabled
    ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload" }
    : {}),
};

// مقصد پروکسی «/api»: اگر بک‌اند روی HTTPS باشد، پروکسی هم به HTTPS وصل می‌شود
// تا هر دو سر (فرانت‌اند و بک‌اند) امن و هم‌راستا باشند.
const proxyTarget =
  process.env.VITE_API_PROXY_TARGET ||
  (backendTlsEnabled ? "https://localhost:8000" : "http://localhost:8000");

const apiProxy = {
  "/api": {
    target: proxyTarget,
    changeOrigin: true,
    // 🌟 مورد ۱۹ (افتا): ارسال سرآیندهای X-Forwarded-* به بک‌اند تا اسکیم واقعی
    // درخواست (https) شناسایی شود و کوکی احراز هویت با ویژگی Secure صادر گردد.
    xfwd: true,
    secure: false, // گواهی خودامضای محیط توسعه، سمت سرور (نه مرورگر) پذیرفته می‌شود
  },
};

// بررسی سریع در دسترس بودن بکاند روی مقصد پروکسی (برای هشدار شفاف در زمان راه‌اندازی)
function probeBackend(target, timeoutMs = 1500) {
  return new Promise((resolve) => {
    try {
      const url = new URL("/api/health", target);
      const mod = url.protocol === "https:" ? https : http;
      const req = mod.get(
        {
          hostname: url.hostname,
          port: url.port || (url.protocol === "https:" ? 443 : 80),
          path: url.pathname,
          rejectUnauthorized: false,
          timeout: timeoutMs,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        }
      );
      req.on("error", () => resolve(false));
      req.on("timeout", () => { req.destroy(); resolve(false); });
    } catch (_) {
      resolve(false);
    }
  });
}

// اگر بکاند خاموش باشد یا روی اسکیم ناهم‌راستا بالا آمده باشد، همان‌جا هشدار واضح می‌دهد
// تا دیگر خطای مبهم «خطا در ارتباط با سرور» در صفحهٔ ورود تکرار نشود.
const backendGuardPlugin = {
  name: "openbot-backend-tls-guard",
  configureServer(server) {
    probeBackend(proxyTarget).then((ok) => {
      if (ok) {
        server.config.logger.info(fa(`\n🔒 پروکسی /api به بکاند امن وصل است: ${proxyTarget}\n`));
      } else {
        server.config.logger.warn(fa(
          `\n⚠️  بکاند روی «${proxyTarget}» پاسخ نداد.\n` +
          `   بکاند را اجرا/ری‌استارت کنید تا روی همان اسکیم بالا بیاید، وگرنه ورود با\n` +
          `   پیام «خطا در ارتباط با سرور» ناموفق می‌شود.\n`
        ));
      }
    });
  },
};

export default defineConfig({
  plugins: [react(), backendGuardPlugin],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    https: httpsConfig,
    proxy: apiProxy,
    headers: webSecurityHeaders,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    https: httpsConfig,
    proxy: apiProxy,
    headers: webSecurityHeaders,
  },
  build: {
    target: 'esnext',
    minify: 'esbuild',
    cssCodeSplit: true,
    chunkSizeWarningLimit: 1500,
    // فشرده‌سازی assets
    assetsInlineLimit: 4096, // فایل‌های زیر ۴KB به base64 تبدیل می‌شوند
    rollupOptions: {
      output: {
        // chunk splitting دستی برای بهترین caching
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // کتابخانه‌های اصلی React — تغییر کمتر = cache بیشتر
            if (id.includes('react-dom') || id.includes('react-router')) {
              return 'vendor-react';
            }
            if (id.includes('react')) {
              return 'vendor-react';
            }
            // انیمیشن — بزرگ و مستقل
            if (id.includes('framer-motion')) {
              return 'vendor-motion';
            }
            // ابزار محاسبات و اکسل — بسیار حجیم و فقط در زمان خروجی مورد نیاز
            if (id.includes('xlsx')) {
              return 'vendor-xlsx';
            }
            // نمودارها — بزرگ و فقط در داشبورد
            if (id.includes('highcharts')) {
              return 'vendor-highcharts';
            }
            // آیکون‌ها — بزرگ و نادر تغییر
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            // Radix UI — مستقل
            if (id.includes('@radix-ui')) {
              return 'vendor-radix';
            }
            // ارتباطات شبکه
            if (id.includes('axios')) {
              return 'vendor-axios';
            }
            // بقیه node_modules
            return 'vendor';
          }
        },
        // نام‌گذاری با hash برای cache busting
        chunkFileNames: 'assets/[name]-[hash].js',
        entryFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
      }
    }
  },
  // بهینه‌سازی esbuild
  esbuild: {
    // حذف console.log در production
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
  },
  // بهینه‌سازی dependency pre-bundling
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-router-dom',
      'axios',
      'framer-motion',
      'lucide-react',
      'clsx',
      'tailwind-merge',
    ],
  },
});
