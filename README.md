# خدماتي — نسخة P0 جاهزة للنشر

تطبيق خدمات منزلية في وهران على Pi Network: طلب دون رسوم معاينة، تسعير بعد الفحص،
الدفع بـ Pi فقط على مرحلتين: عربون 50% بـ Pi بعد اعتماد السعر، والباقي 50% بـ Pi بعد إنجاز الخدمة. قائمة الخدمات موسّعة (14 خدمة):
سباكة، كهرباء، تكييف، أجهزة كهربائية، نجارة، بناء وترميم، دهان، ألمنيوم وزجاج،
حدادة، كاميرات مراقبة، إنترفون، شبكات وإنترنت، تنظيف، نقل وتركيب أثاث.

هذه النسخة تطبّق إصلاحات **P0** من تقرير الفحص الشامل:

- قاعدة بيانات Postgres دائمة بدل التخزين في ذاكرة Serverless.
- تحقق خادمي من هوية Pi (`GET /v2/me`) وربط كل طلب بـ `pi_uid`؛ لا أحد يرى طلبات غيره.
- تحقق كامل من الدفعة في Pi عند `approve` و`complete`: المبلغ، الصاحب، `metadata.orderId`،
  الاتجاه، الشبكة، ومحفظة التطبيق. لا يُوثق بأي قيمة من المتصفح.
- انتقالات حالة ذرّية مشروطة بالحالة في SQL + `UNIQUE(payment_id, txid, idempotency_key)`.
- طلب دفع الباقي بـ Pi للمشرف فقط بعد إنجاز الخدمة، التقييم لصاحب الطلب بعد الاكتمال مرة واحدة.
- جلسة مشرف `HttpOnly` Cookie مخزّنة Hash وقابلة للإلغاء + Rate Limit على الدخول وإنشاء الطلبات والدفع.
- استرجاع الدفعات غير المكتملة: إكمال إن وُجدت معاملة، إلغاء وتحرير الحجز إن لم توجد.
- واجهة مفصولة (`index.html` + `styles.css` + `app.js`) مع CSP ورؤوس أمان، دون `onclick` مضمّنة.
- الإجمالي بـ Pi فقط يثبّت وقت التسعير (العربون والباقي)، ومتوسط التقييم من الخادم.
- قبل نشر نسخة الدفع على مرحلتين على قاعدة موجودة، أعد تشغيل `db/schema.sql` (آمن لإعادة التشغيل) لإضافة أعمدة/حالات دفع الباقي؛ عمود `cash_amount_dzd` القديم يبقى للتوافق بقيمة افتراضية 0.

## البنية

```
index.html / styles.css / app.js   الواجهة العربية RTL
api/config.js                      إعدادات عامة (sandbox/واتساب) من البيئة
api/stats.js                       متوسط التقييم العام
api/orders/index.js                الطلبات + دخول المشرف
api/pi/approve.js                  اعتماد دفعة بعد التحقق من Pi
api/pi/complete.js                 إكمال دفعة (txid من Pi فقط)
api/pi/incomplete.js               استرجاع/إلغاء دفعة غير مكتملة
lib/pure.js                        دوال نقية قابلة للاختبار
lib/server.js                      DB، هوية Pi، جلسة المشرف، Rate Limit
lib/payments.js                    منطق الدفع المشترك
db/schema.sql                      مخطط قاعدة البيانات
scripts/migrate.mjs                تشغيل المخطط
test/pure.test.js                  اختبارات وحدة
```

## النشر خطوة بخطوة

### 1) قاعدة البيانات (Neon)

1. أنشئ مشروعًا مجانيًا على [neon.tech](https://neon.tech) (أو Supabase/Vercel Postgres).
2. انسخ رابط الاتصال `DATABASE_URL` (يبدأ بـ `postgres://` وينتهي عادة بـ `?sslmode=require`).
3. أنشئ الجداول بإحدى طريقتين:
   - الصق محتوى `db/schema.sql` في SQL Editor داخل Neon ونفّذه، أو
   - محليًا: `DATABASE_URL=postgres://... npm install && npm run migrate`

### 2) متغيرات البيئة في Vercel

من `.env.example`، أضف في **Project Settings → Environment Variables**:

| المتغير | القيمة |
|---|---|
| `DATABASE_URL` | رابط Postgres من الخطوة 1 |
| `PI_API_KEY` | مفتاح Pi Platform API من Developer Portal |
| `PI_SANDBOX` | Server-side network validation only (`/api/config` exposes it as `piSandbox`): `true` for Testnet validation, `false` for Mainnet. It does not control `Pi.init` — the frontend correctly hard-codes `sandbox: false` inside Pi Browser, including on Testnet (`sandbox: true` is only for the desktop Pi Sandbox simulator), so `PI_SANDBOX=true` is not what makes Testnet login work. |
| `PI_APP_WALLET_ADDRESS` | عنوان محفظة التطبيق المستلمة (موصى به بشدة) |
| `ADMIN_PASSCODE` | رمز مشرف طويل وعشوائي (16+ حرفًا) |
| `WHATSAPP_NUMBER` | رقم واتساب بصيغة دولية دون `+` |

### 3) النشر على Vercel

- ارفع المشروع إلى GitHub ثم **Import** في Vercel (Framework Preset: Other، دون Build Command)، أو
- من مجلد المشروع: `npx vercel --prod`

لا حاجة لأي إعداد بناء؛ الدوال في `api/` تعمل كـ Serverless Functions،
و`@neondatabase/serverless` يُثبّت من `package.json`.

### 4) Pi Developer Portal

1. سجّل التطبيق واربطه بنطاق Vercel النهائي، وأكمل تحقق النطاق إن طُلب.
2. تأكد أن محفظة التطبيق مضبوطة، وأن `PI_API_KEY` من نفس التطبيق.
3. جرّب أولًا بـ `PI_SANDBOX=true` داخل Pi Browser (Testnet) دورة كاملة:
   دخول Pi ← طلب ← دخول مشرف وتسعير (الإجمالي بـ Pi) ← دفع العربون 50% بـ Pi ← إنجاز الخدمة وطلب دفع الباقي (مشرف) ← دفع الباقي 50% بـ Pi ← تقييم.
4. عند نجاح التجربة: غيّر `PI_SANDBOX=false` في Vercel وأعد النشر، ثم اختبر بمبلغ صغير على Mainnet.

## اختبارات محلية

```bash
npm install
npm test        # اختبارات التحقق من الدفع والمبالغ والرمز
npm run check   # فحص صياغة كل ملفات JS وغياب الأنماط الخطرة القديمة
```

## ملاحظات تشغيلية

- **تسجيل الدخول إلزامي** لإنشاء طلب أو الدفع؛ الزائر لا يرى أي طلبات.
- **إعادة التسعير** مسموحة فقط قبل حجز دفعة (`payment_id` فارغ)؛ بعد الدفع يستحيل تغيير السعر.
- **إلغاء الطلب** متاح لصاحبه قبل الدفع. بعد دفع Pi، الإلغاء/الاسترجاع يدوي عبر واتساب.
- جلسة المشرف تنتهي بعد 4 ساعات أو عند الضغط على «قفل» (إلغاء فعلي على الخادم).
- كل انتقال يُسجّل في جدول `audit_log`.
- لا تضع `ADMIN_PASSCODE` أو `PI_API_KEY` أو `DATABASE_URL` في الكود أو Git أبدًا.
