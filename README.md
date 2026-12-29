# اتصال سایت به گوگل‌شیت (راهنمای کوتاه)

۱. وارد https://sheets.new شو و یک گوگل‌شیت خالی بساز (اسمش را مثلاً «نتایج آزمون» بگذار).
۲. از منوی بالا: **Extensions ← Apps Script** را بزن.
۳. هر چه در فایل `Code.gs` باز شده پاک کن و به‌جایش کل محتوای فایل `apps-script\Code.gs` از پوشه پروژه را کپی/پیست کن.
۴. در خط `SHARED_TOKEN` یک رشته دلخواه بگذار، مثلاً:
   `SHARED_TOKEN: "quiz-1404-k9x2m7",`
۵. ذخیره کن (Ctrl+S).
۶. دکمه آبی **Deploy ← New deployment** را بزن. روی چرخ‌دنده کنار Select type کلیک کن و **Web app** را انتخاب کن.
   - Execute as: **Me**
   - Who has access: **Anyone**
   بعد **Deploy** را بزن.
۷. اگر پنجره مجوز باز شد: **Authorize access** ← حساب گوگلت ← **Advanced** ← **Go to ... (unsafe)** ← **Allow**.
۸. آدرسی که نشان می‌دهد و به `/exec` ختم می‌شود را کپی کن (Web app URL).
۹. در پوشه پروژه فایل `assets\config.js` را با Notepad باز کن و دو مقدار را پر کن و ذخیره کن:

```js
window.QUIZ_CONFIG = {
  SHEETS_ENDPOINT: "https://script.google.com/macros/s/XXXX/exec",
  SHEETS_TOKEN: "quiz-1404-k9x2m7",
  QUIZ_ID: "laptop-repair-basics",
  REQUEST_TIMEOUT_MS: 20000
};
```

۱۰. پوشه پروژه را در یک ریپازیتوری گیت‌هاب آپلود کن؛ بعد در GitHub: **Settings ← Pages ← Branch: main / (root) ← Save**.
    آدرس سایت می‌شود: `https://نام‌کاربری.github.io/نام‌ریپو/`

هر بار که `Code.gs` را عوض کردی، باید دوباره **Deploy ← Manage deployments ← ویرایش (مداد) ← Version: New version** بزنی.

## دیدن نتایج

- ساده‌ترین راه: خود گوگل‌شیت را باز کن (شیت `Results`).
- برای ذخیره روی کامپیوتر، از منوی فایل گوگل‌شیت گزینه دانلود CSV یا Excel را انتخاب کن.
- دریافت نتایج از طریق وب‌اپ به‌طور پیش‌فرض غیرفعال است تا توکن عمومی سایت دسترسی به اطلاعات دانشجویان ندهد.

## تست بدون گوگل (اختیاری)

```
powershell -ExecutionPolicy Bypass -File tools\preview.ps1
```

بعد `http://127.0.0.1:8080/` را در مرورگر باز کن؛ نتایج در `preview-data\results.json` ذخیره می‌شود.
