"use strict";

const STATUS_LABELS = {
  WAITING_QUOTE: "بانتظار المعاينة / التسعير",
  WAITING_PI_PAYMENT: "بانتظار دفع العربون (50% Pi)",
  HALF_PI_PAID_PENDING_CASH: "تم دفع العربون — بانتظار إنجاز الخدمة",
  DEPOSIT_PAID: "تم دفع العربون — بانتظار إنجاز الخدمة",
  WAITING_BALANCE_PI_PAYMENT: "تم إنجاز الخدمة — بانتظار دفع الباقي (50% Pi)",
  COMPLETED: "مكتمل",
  CANCELLED: "ملغي",
  EXPIRED: "منتهي",
};

const ERROR_MESSAGES = {
  login_with_pi_required: "سجل دخولك بـ Pi أولًا.",
  invalid_passcode: "رمز المشرف غير صحيح.",
  admin_required: "يلزم فتح قسم المشرف أولًا.",
  invalid_input: "تحقق من الحقول المدخلة.",
  invalid_quote: "تحقق من مبلغ التسعير.",
  invalid_state: "لا يمكن تنفيذ هذا الإجراء في حالة الطلب الحالية.",
  cannot_rate: "لا يمكن تقييم هذا الطلب الآن.",
  payment_mismatch: "بيانات الدفعة لا تطابق الطلب. لم يتم اعتماد الدفع.",
  rate_limited: "محاولات كثيرة. انتظر قليلًا ثم أعد المحاولة.",
  order_not_found: "الطلب غير موجود.",
};

const state = {
  config: null,
  piReady: false,
  currentUser: null,
  authToken: sessionStorage.getItem("khadamati_pi_token") || null,
  role: null, // "user" | "admin"
  orders: [],
  paymentInFlight: false,
  pendingIncomplete: [],
  orderIdempotencyKey: null,
  lastFocused: null,
};

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function apiFetch(url, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.authToken) headers.Authorization = `Bearer ${state.authToken}`;
  const response = await fetch(url, { credentials: "same-origin", ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(ERROR_MESSAGES[data.error] || "حدث خطأ. أعد المحاولة."), {
      code: data.error,
      status: response.status,
    });
  }
  return data;
}

async function loadConfig() {
  const response = await fetch("/api/config", { credentials: "same-origin" });
  if (!response.ok) throw new Error("config_failed");
  state.config = await response.json();
  if (window.Pi) {
    // sandbox:true is only for the desktop Pi Sandbox simulator; inside
    // Pi Browser the network (Testnet/Mainnet) comes from the app
    // registration in the Developer Portal, so init must use false.
    await Pi.init({ version: "2.0", sandbox: false });
    state.piReady = true;
  }
}

async function loadStats() {
  try {
    const response = await fetch("/api/stats", { credentials: "same-origin" });
    if (!response.ok) return;
    const data = await response.json();
    const badge = document.getElementById("rating-summary-badge");
    badge.textContent = data.ratingCount
      ? `${data.ratingAverage} / 5 ★ (${data.ratingCount} تقييم)`
      : "لا توجد تقييمات بعد";
  } catch {
    /* الشارة ليست حرجة */
  }
}

function onIncompletePaymentFound(payment) {
  if (!payment?.identifier) return undefined;
  return apiFetch("/api/pi/incomplete", {
    method: "POST",
    body: JSON.stringify({ paymentId: payment.identifier }),
  }).catch((error) => {
    console.error("incomplete_payment_recovery_failed", error);
    state.pendingIncomplete.push(payment.identifier);
  });
}

async function processPendingIncomplete() {
  const pending = state.pendingIncomplete.splice(0);
  for (const paymentId of pending) {
    try {
      await apiFetch("/api/pi/incomplete", {
        method: "POST",
        body: JSON.stringify({ paymentId }),
      });
    } catch (error) {
      console.error("incomplete_payment_recovery_failed", error);
    }
  }
  if (pending.length) await syncOrders();
}

async function loginWithPi() {
  if (!state.piReady || !window.Pi) {
    alert("افتح التطبيق داخل Pi Browser.");
    return false;
  }
  try {
    const auth = await Pi.authenticate(["username", "payments"], onIncompletePaymentFound);
    state.currentUser = auth.user;
    state.authToken = auth.accessToken || null;
    if (state.authToken) sessionStorage.setItem("khadamati_pi_token", state.authToken);
    updateUserBadge();
    await processPendingIncomplete();
    await syncOrders();
    return Boolean(state.authToken);
  } catch (error) {
    console.error(error);
    alert(`تعذّر تسجيل الدخول بـ Pi. ${error?.message || error || ""}`.trim());
    return false;
  }
}

function updateOrderSubmitState() {
  const submitBtn = document.getElementById("order-submit-btn");
  if (!submitBtn) return;
  const loggedIn = Boolean(state.currentUser);
  submitBtn.disabled = !loggedIn;
  submitBtn.title = loggedIn ? "" : "سجل دخولك بـ Pi أولًا لإرسال الطلب";
  let hint = document.getElementById("order-login-hint");
  if (!hint) {
    hint = document.createElement("p");
    hint.id = "order-login-hint";
    hint.className = "notice";
    submitBtn.after(hint);
  }
  hint.textContent = loggedIn ? "" : "سجل دخولك بـ Pi أولًا لإرسال الطلب";
  hint.hidden = loggedIn;
}

function updateUserBadge() {
  updateOrderSubmitState();
  const badge = document.getElementById("user-status-badge");
  const button = document.getElementById("pi-auth-btn");
  if (state.currentUser?.username) {
    badge.textContent = `👤 @${state.currentUser.username}`;
    button.textContent = `@${state.currentUser.username}`;
  } else {
    badge.textContent = "👤 ضيف — سجل دخولك بـ Pi";
    button.textContent = "دخول بـ Pi";
  }
}

async function syncOrders() {
  try {
    const data = await apiFetch("/api/orders");
    state.role = data.role;
    state.orders = Array.isArray(data.orders) ? data.orders : [];
    if (data.user) {
      state.currentUser = data.user;
      updateUserBadge();
    }
  } catch (error) {
    if (error.status === 401) {
      // جلسة منتهية أو زائر: لا نعرض أي طلبات محفوظة محليًا.
      state.role = null;
      state.orders = [];
      if (state.authToken) {
        state.authToken = null;
        state.currentUser = null;
        sessionStorage.removeItem("khadamati_pi_token");
        updateUserBadge();
      }
    } else {
      console.error(error);
    }
  }
  syncAdminUI();
  renderOrders();
}

function selectService(element) {
  document.querySelectorAll(".service-card").forEach((card) => {
    card.classList.remove("active");
    card.setAttribute("aria-pressed", "false");
  });
  element.classList.add("active");
  element.setAttribute("aria-pressed", "true");
  document.getElementById("order-service").value = element.dataset.service;
}

async function handleOrderSubmit(event) {
  event.preventDefault();
  if (!state.authToken) {
    const loggedIn = await loginWithPi();
    if (!loggedIn) return;
  }
  if (!state.orderIdempotencyKey) {
    state.orderIdempotencyKey = crypto.randomUUID();
  }
  const submitButton = document.getElementById("order-submit-btn");
  submitButton.disabled = true;
  try {
    const payload = {
      serviceName: document.getElementById("order-service").value.trim(),
      area: document.getElementById("order-area").value.trim(),
      customerName: document.getElementById("order-customer").value.trim(),
      phone: document.getElementById("order-phone").value.trim(),
      details: document.getElementById("order-details").value.trim(),
      idempotencyKey: state.orderIdempotencyKey,
    };
    const data = await apiFetch("/api/orders", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    state.orderIdempotencyKey = null;
    event.target.reset();
    document.getElementById("order-service").value =
      document.querySelector(".service-card.active")?.dataset.service || "سباكة";
    await syncOrders();
    alert(`تم إنشاء الطلب ${data.order.orderId} بدون رسوم معاينة.`);
  } catch (error) {
    // لا طلب وهمي محليًا: نفس Idempotency Key يبقى لإعادة محاولة آمنة.
    alert(error.message || "تعذّر إرسال الطلب. تحقق من الاتصال وأعد المحاولة.");
  } finally {
    submitButton.disabled = false;
  }
}

async function payHalfWithPi(orderId, stage = "deposit") {
  if (state.paymentInFlight) return;
  if (!state.piReady || !window.Pi) return alert("افتح التطبيق داخل Pi Browser.");
  // Always re-authenticate before createPayment: a token restored from
  // sessionStorage does not grant the Pi SDK "payments" scope in this page load.
  {
    const loggedIn = await loginWithPi();
    if (!loggedIn) return;
  }
  const order = state.orders.find((item) => item.orderId === orderId);
  const amountPi = stage === "balance" ? Number(order?.balancePi ?? (order ? order.totalPi - order.halfPi : 0)) : Number(order?.halfPi); if (!order || !amountPi) return alert("لم يتم اعتماد السعر لهذا الطلب بعد.");

  state.paymentInFlight = true;
  renderOrders();
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("انتهت مهلة الدفع. تحقق من حالة الطلب قبل إعادة المحاولة.")),
        5 * 60 * 1000
      );
      const done = (fn, value) => {
        clearTimeout(timeout);
        fn(value);
      };
      Pi.createPayment(
        {
          amount: amountPi,
          memo: `خدماتي - ${order.serviceName} - ${order.orderId} - ${stage === "balance" ? "الباقي" : "عربون"}`,
          metadata: { orderId: order.orderId, stage },
        },
        {
          onReadyForServerApproval: async (paymentId) => {
            try {
              await apiFetch("/api/pi/approve", {
                method: "POST",
                body: JSON.stringify({ paymentId, orderId: order.orderId }),
              });
            } catch (error) {
              done(reject, error);
            }
          },
          onReadyForServerCompletion: async (paymentId) => {
            try {
              await apiFetch("/api/pi/complete", {
                method: "POST",
                body: JSON.stringify({ paymentId }),
              });
              done(resolve);
            } catch (error) {
              done(reject, error);
            }
          },
          onCancel: () => done(reject, new Error("تم إلغاء الدفع.")),
          onError: (error) => done(reject, error instanceof Error ? error : new Error("تعذّر إتمام الدفع بـ Pi.")),
        }
      );
    });
    await syncOrders();
    alert(stage === "balance" ? `تم تأكيد دفع الباقي (${amountPi} Pi) للطلب ${order.orderId}. اكتمل الدفع بـ Pi.` : `تم تأكيد العربون (${amountPi} Pi) للطلب ${order.orderId}. الباقي بـ Pi بعد إنجاز الخدمة.`);
  } catch (error) {
    console.error(error);
    await syncOrders();
    alert(error.message || "تعذّر إتمام الدفع بـ Pi.");
  } finally {
    state.paymentInFlight = false;
    renderOrders();
  }
}

async function requestBalancePayment(orderId) {
  try {
    await apiFetch("/api/orders", {
      method: "PATCH",
      body: JSON.stringify({ orderId, action: "REQUEST_BALANCE_PAYMENT" }),
    });
    await syncOrders();
  } catch (error) {
    alert(error.message);
  }
}

async function cancelOrder(orderId) {
  if (!confirm(`إلغاء الطلب ${orderId}؟`)) return;
  try {
    await apiFetch("/api/orders", {
      method: "PATCH",
      body: JSON.stringify({ orderId, action: "CANCEL_ORDER" }),
    });
    await syncOrders();
  } catch (error) {
    alert(error.message);
  }
}

async function submitOrderRating(orderId) {
  const score = Number(document.getElementById(`rating-${orderId}`)?.value);
  if (!score) return;
  try {
    await apiFetch("/api/orders", {
      method: "PATCH",
      body: JSON.stringify({ orderId, action: "RATE_ORDER", rating: score }),
    });
    await syncOrders();
    await loadStats();
  } catch (error) {
    alert(error.message);
  }
}

function sendOrderToWhatsApp(orderId) {
  const order = state.orders.find((item) => item.orderId === orderId);
  if (!order || !state.config?.whatsappNumber) return;
  const lines = [
    "سلام، بخصوص طلبي من خدماتي:",
    `رقم الطلب: ${order.orderId}`,
    `الخدمة: ${order.serviceName}`,
    `الحي/البلدية: ${order.area}`,
    `الحالة: ${STATUS_LABELS[order.status] || order.status}`,
  ];
  if (order.totalPi) {
    lines.push(
      `الإجمالي: ${order.totalPi} Pi | العربون (50% Pi): ${order.halfPi} Pi | الباقي (50% Pi): ${order.balancePi} Pi`
    );
  }
  if (order.details) lines.push(`التفاصيل: ${order.details}`);
  window.open(
    `https://wa.me/${state.config.whatsappNumber}?text=${encodeURIComponent(lines.join("\n"))}`,
    "_blank",
    "noopener,noreferrer"
  );
}

function populateQuoteOrdersSelect() {
  const select = document.getElementById("quote-order-select");
  const quotable = state.orders.filter((order) =>
    ["WAITING_QUOTE", "WAITING_PI_PAYMENT"].includes(order.status)
  );
  select.innerHTML = quotable.length
    ? quotable
        .map(
          (order) =>
            `<option value="${escapeHtml(order.orderId)}">${escapeHtml(order.orderId)} — ${escapeHtml(order.serviceName)} (${escapeHtml(order.area)}) — ${escapeHtml(order.customerName)} ${escapeHtml(order.phone)}</option>`
        )
        .join("")
    : `<option value="">لا توجد طلبات بانتظار التسعير</option>`;
}

function updateQuotePreview() {
  const total = Number(document.getElementById("quote-total-pi").value);
  const halfPi = total > 0 ? Math.round((total / 2) * 1e7) / 1e7 : 0;
  const balancePi = total > 0 ? Math.round((total - halfPi) * 1e7) / 1e7 : 0;
  document.getElementById("quote-preview").innerHTML =
    `العربون (50% Pi): <strong>${halfPi} Pi</strong> | الباقي (50% Pi): <strong>${balancePi} Pi</strong>`;
}

async function handleQuoteSubmit(event) {
  event.preventDefault();
  const orderId = document.getElementById("quote-order-select").value;
  const totalPi = Number(document.getElementById("quote-total-pi").value);
  const quoteNotes = document.getElementById("quote-notes").value.trim();
  if (!orderId) return alert("اختر طلبًا أولًا.");
  try {
    await apiFetch("/api/orders", {
      method: "PATCH",
      body: JSON.stringify({ orderId, action: "SET_QUOTE", totalPi, quoteNotes }),
    });
    event.target.reset();
    updateQuotePreview();
    await syncOrders();
    alert(`تم اعتماد السعر للطلب ${orderId}.`);
  } catch (error) {
    alert(error.message);
  }
}

function syncAdminUI() {
  const isAdmin = state.role === "admin";
  document.getElementById("admin-quote-section").hidden = !isAdmin; if (isAdmin) { const bar = document.getElementById("admin-lock-bar"); bar.hidden = false; bar.style.display = ""; }
  document.getElementById("admin-lock-status").textContent = isAdmin
    ? "🔓 وضع المشرف مفعّل (يمكن تسعير الطلبات وطلب دفع الباقي بـ Pi)"
    : "🔒 قسم التسعير مقفل (للمشرف/الحرفي فقط)";
  document.getElementById("orders-title").textContent = isAdmin ? "📋 كل الطلبات (مشرف)" : "📋 طلباتي";
}

async function unlockAdmin() {
  const input = document.getElementById("admin-pin-input");
  const passcode = input.value;
  if (!passcode) return alert("أدخل رمز المشرف.");
  try {
    await apiFetch("/api/orders", {
      method: "POST",
      body: JSON.stringify({ action: "VERIFY_ADMIN", passcode }),
    });
    input.value = "";
    await syncOrders();
  } catch (error) {
    alert(error.message);
  }
}

async function lockAdmin() {
  try {
    await apiFetch("/api/orders", {
      method: "POST",
      body: JSON.stringify({ action: "LOGOUT_ADMIN" }),
    });
  } catch {
    /* القفل المحلي يتم على أي حال عبر إعادة المزامنة */
  }
  state.role = null;
  await syncOrders();
}

function openLegalModal(type) {
  const legal = {
    terms: {
      title: "الشروط والأحكام — خدماتي",
      html: `<p>• لا توجد رسوم معاينة مسبقة؛ يُحدد السعر بعد الفحص ويُعرض عليك قبل أي دفع.</p>
             <p>• الدفع بـ Pi فقط على مرحلتين: عربون 50% بـ Pi بعد اعتماد السعر، والباقي 50% بـ Pi بعد إنجاز الخدمة.</p>
             <p>• يمكنك إلغاء الطلب قبل دفع حصة Pi. بعد الدفع، أي إلغاء أو استرجاع يتم بالاتفاق المباشر معنا عبر واتساب مع ذكر رقم الطلب.</p>
             <p>• رقم الطلب (orderId) هو مرجع المتابعة الوحيد؛ احتفظ به.</p>`,
    },
    privacy: {
      title: "سياسة الخصوصية — خدماتي",
      html: `<p>• نستعمل اسم مستخدم Pi ومعرّفه لربط طلباتك بحسابك فقط، ونتحقق من هويتك على الخادم.</p>
             <p>• الاسم والهاتف والحي وتفاصيل العطل تُستعمل لتنفيذ الخدمة والتواصل معك، ولا تُعرض لزبائن آخرين.</p>
             <p>• لا نطلب ولا نخزّن Secret Seed أو كلمة مرور محفظة Pi أبدًا.</p>
             <p>• تُحفظ الطلبات في قاعدة بيانات لمتابعة الحالة والدفع والتقييم، ويمكنك طلب حذف بياناتك عبر واتساب.</p>`,
    },
  }[type];
  state.lastFocused = document.activeElement;
  document.getElementById("legal-modal-title").textContent = legal.title;
  document.getElementById("legal-modal-body").innerHTML = legal.html;
  document.getElementById("legal-modal").hidden = false;
  document.getElementById("legal-close-btn").focus();
}

function closeLegalModal() {
  document.getElementById("legal-modal").hidden = true;
  state.lastFocused?.focus?.();
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ar-DZ");
}

function renderOrders() {
  const container = document.getElementById("orders-list");
  if (!state.orders.length) {
    container.innerHTML = `<div class="empty-orders">${
      state.role
        ? "لا توجد طلبات بعد. أرسل طلبًا بدون رسوم معاينة."
        : "سجل دخولك بـ Pi لعرض طلباتك."
    }</div>`;
    populateQuoteOrdersSelect();
    return;
  }

  container.innerHTML = state.orders
    .map((order) => {
      let actions = "";
      if (order.status === "WAITING_PI_PAYMENT" && state.currentUser && order.username === state.currentUser.username) {
        actions += `<button class="btn-pi" data-action="pay" data-stage="deposit" data-order-id="${escapeHtml(order.orderId)}" ${state.paymentInFlight ? "disabled" : ""}>ادفع العربون بـ Pi (${escapeHtml(order.halfPi)} Pi)</button>`;
      }
      if (order.status === "WAITING_BALANCE_PI_PAYMENT" && state.currentUser && order.username === state.currentUser.username) {
        actions += `<button class="btn-pi" data-action="pay" data-stage="balance" data-order-id="${escapeHtml(order.orderId)}" ${state.paymentInFlight ? "disabled" : ""}>ادفع الباقي بـ Pi (${escapeHtml(order.balancePi)} Pi)</button>`;
      }
      if (["DEPOSIT_PAID", "HALF_PI_PAID_PENDING_CASH"].includes(order.status) && state.role === "admin") {
        actions += `<button class="btn-pi" data-action="balance-request" data-order-id="${escapeHtml(order.orderId)}">إتمام الخدمة وطلب دفع الباقي بـ Pi</button>`;
      }
      if (
        state.role === "user" &&
        ["WAITING_QUOTE", "WAITING_PI_PAYMENT"].includes(order.status)
      ) {
        actions += `<button class="btn-danger" data-action="cancel" data-order-id="${escapeHtml(order.orderId)}">إلغاء الطلب</button>`;
      }
      actions += `<button class="btn-secondary" data-action="wa" data-order-id="${escapeHtml(order.orderId)}">واتساب</button>`;
      if (order.status === "COMPLETED" && state.role === "user") {
        actions += order.rating
          ? `<span>⭐ تقييمك: ${escapeHtml(order.rating)}/5</span>`
          : `<div class="rating-box"><label for="rating-${escapeHtml(order.orderId)}">قيّم الخدمة</label><select id="rating-${escapeHtml(order.orderId)}"><option value="5">5 نجوم</option><option value="4">4 نجوم</option><option value="3">3 نجوم</option><option value="2">2 نجوم</option><option value="1">1 نجمة</option></select><button class="btn-secondary" data-action="rate" data-order-id="${escapeHtml(order.orderId)}">إرسال التقييم</button></div>`;
      }
      const adminLine =
        state.role === "admin"
          ? `<div><strong>الزبون:</strong> ${escapeHtml(order.customerName)} (@${escapeHtml(order.username)}) | <span class="ltr">${escapeHtml(order.phone)}</span></div>
             ${order.details ? `<div><strong>التفاصيل:</strong> ${escapeHtml(order.details)}</div>` : ""}`
          : "";
      return `
        <div class="order-card">
          <div class="order-top">
            <span class="order-id ltr">${escapeHtml(order.orderId)}</span>
            <span class="status-badge status-${escapeHtml(order.status)}">${escapeHtml(STATUS_LABELS[order.status] || order.status)}</span>
          </div>
          <div class="order-details">
            <div><strong>الخدمة:</strong> ${escapeHtml(order.serviceName)} | <strong>الحي:</strong> ${escapeHtml(order.area)}</div>
            ${adminLine}
            <div><strong>التاريخ:</strong> ${escapeHtml(formatDate(order.createdAt))}</div>
          </div>
          <div class="order-pricing">
            ${
              order.totalPi
                ? `<div><strong>الإجمالي:</strong> ${escapeHtml(order.totalPi)} Pi | <strong>العربون (50% Pi):</strong> ${escapeHtml(order.halfPi)} Pi | <strong>الباقي (50% Pi):</strong> ${escapeHtml(order.balancePi)} Pi</div>
                   ${order.quoteNotes ? `<div>${escapeHtml(order.quoteNotes)}</div>` : ""}
                   ${order.txid ? `<div class="order-txid ltr">txid: ${escapeHtml(order.txid)}</div>` : ""}`
                : "السعر يُحدد بعد المعاينة (بدون رسوم معاينة)."
            }
          </div>
          <div class="order-actions">${actions}</div>
        </div>`;
    })
    .join("");
  populateQuoteOrdersSelect();
}

document.getElementById("pi-auth-btn").addEventListener("click", loginWithPi);
document.getElementById("services-section").addEventListener("click", (event) => {
  const card = event.target.closest(".service-card");
  if (card) { selectService(card); document.querySelector("#request-section")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); }
});
document.getElementById("order-form").addEventListener("submit", handleOrderSubmit);
document.getElementById("quote-form").addEventListener("submit", handleQuoteSubmit);
document.getElementById("quote-total-pi").addEventListener("input", updateQuotePreview);
document.getElementById("refresh-orders-btn").addEventListener("click", syncOrders);
document.getElementById("admin-toggle-btn")?.addEventListener("click", () => { const bar = document.getElementById("admin-lock-bar"); const show = bar.hidden; bar.hidden = !show; bar.style.display = show ? "" : "none"; if (show) bar.scrollIntoView({ behavior: "smooth" }); }); document.getElementById("admin-unlock-btn").addEventListener("click", unlockAdmin);
document.getElementById("admin-lock-btn").addEventListener("click", lockAdmin);
document.getElementById("legal-close-btn").addEventListener("click", closeLegalModal);
document.getElementById("legal-modal").addEventListener("click", (event) => {
  if (event.target.id === "legal-modal") closeLegalModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeLegalModal();
});
document.querySelectorAll("[data-legal]").forEach((button) => {
  button.addEventListener("click", () => openLegalModal(button.dataset.legal));
});
document.getElementById("orders-list").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, orderId, stage } = button.dataset;
  if (action === "pay") payHalfWithPi(orderId, stage);
  if (action === "balance-request") requestBalancePayment(orderId);
  if (action === "cancel") cancelOrder(orderId);
  if (action === "wa") sendOrderToWhatsApp(orderId);
  if (action === "rate") submitOrderRating(orderId);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && (state.authToken || state.role === "admin")) {
    syncOrders();
  }
});

updateOrderSubmitState();

(async function init() {
  try {
    await loadConfig();
  } catch (error) {
    console.error(error);
    alert("تعذّر تحميل إعدادات التطبيق. أعد تحميل الصفحة.");
  }
  updateUserBadge();
  await loadStats();
  await syncOrders();
})();
