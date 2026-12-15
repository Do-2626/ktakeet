import React, { useEffect, useMemo, useState } from "react";

type Expense = {
  id: string;
  date: string;
  item: string;
  amount: number;
  payer: string;
};
type Withdrawal = {
  id: string;
  date: string;
  person: string;
  count: number;
  weight: number;
  note: string;
};
type Death = { id: string; date: string; count: number; note: string };

type SettingsValue = { initialCount: number; partners: string[] };

type StoredRecord = { id: string; value: unknown };
type DataDocument = Record<string, StoredRecord[]>;

const GITHUB_REPOSITORY = "Do-2626/ktakeet";
const DATA_FILE_PATH = "data/records.json";
const GITHUB_TOKEN_STORAGE_KEY = "rtl50:github-token";
const ALLOWED_COLLECTIONS = new Set([
  "settings",
  "expenses",
  "withdrawals",
  "deaths",
]);
const EMPTY_DOCUMENT: DataDocument = {
  settings: [],
  expenses: [],
  withdrawals: [],
  deaths: [],
};
let githubAccessToken: string | null = null;

function setGitHubAccessToken(token: string | null) {
  githubAccessToken = token;
}

async function getDataDocument() {
  if (!githubAccessToken) throw new Error("أدخل رمز GitHub للاتصال بالمستودع.");

  const response = await fetch(
    `https://api.github.com/repos/${GITHUB_REPOSITORY}/contents/${DATA_FILE_PATH}?ref=main`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${githubAccessToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    },
  );
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = result?.message || `HTTP ${response.status}`;
    throw new Error(`تعذر قراءة ملف البيانات من GitHub: ${detail}`);
  }
  if (!result?.content || !result?.sha)
    throw new Error("ملف البيانات في GitHub غير صالح.");

  try {
    const binary = atob(result.content.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, (character) =>
      character.charCodeAt(0),
    );
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error("بيانات غير صالحة");
    }
    const document = parsed as Record<string, unknown>;
    for (const collection of ALLOWED_COLLECTIONS) {
      const records = document[collection];
      if (
        records !== undefined &&
        (!Array.isArray(records) ||
          records.some(
            (record) =>
              typeof record !== "object" ||
              record === null ||
              typeof record.id !== "string" ||
              !("value" in record),
          ))
      ) {
        throw new Error("بيانات غير صالحة");
      }
    }
    return {
      document: { ...EMPTY_DOCUMENT, ...document },
      sha: result.sha as string,
    };
  } catch {
    throw new Error("تعذر قراءة JSON داخل ملف البيانات في GitHub.");
  }
}

function encodeBase64(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function callApi(action: string, args: Record<string, unknown>) {
  const collection = String(args.collection || "");
  if (!ALLOWED_COLLECTIONS.has(collection))
    throw new Error("نوع البيانات المطلوب غير مدعوم.");

  const { document, sha } = await getDataDocument();
  const records = document[collection] || [];
  if (action === "records.list") return { records };

  let result: StoredRecord | { id: string };
  if (action === "records.create") {
    const id = String(args.idempotency_key || uid("record"));
    const existing = records.find((record) => record.id === id);
    if (existing) {
      result = existing;
    } else {
      const created = { id, value: args.value };
      document[collection] = [...records, created];
      result = created;
    }
  } else if (action === "records.replace") {
    const id = String(args.id);
    if (!records.some((record) => record.id === id))
      throw new Error("السجل المطلوب تعديله غير موجود.");
    document[collection] = records.map((record) =>
      record.id === id ? { id, value: args.value } : record,
    );
    result = { id, value: args.value };
  } else if (action === "records.delete") {
    const id = String(args.id);
    document[collection] = records.filter((record) => record.id !== id);
    result = { id };
  } else {
    throw new Error("عملية غير مدعومة.");
  }

  const response = await fetch(
    `https://api.github.com/repos/${GITHUB_REPOSITORY}/contents/${DATA_FILE_PATH}`,
    {
      method: "PUT",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${githubAccessToken}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({
        message: "Update ledger data",
        content: encodeBase64(`${JSON.stringify(document, null, 2)}\n`),
        sha,
        branch: "main",
      }),
    },
  );
  const saved = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = saved?.message || `HTTP ${response.status}`;
    throw new Error(`تعذر حفظ البيانات في GitHub: ${detail}`);
  }
  return result;
}

function today() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fmt(n: number, decimals = 2) {
  if (!Number.isFinite(n)) return "0";
  return n.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
function fmtInt(n: number) {
  return Math.round(n).toLocaleString("en-US");
}
function uid(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const DEFAULT_PARTNERS = ["بابا", "الام", "محمود", "محمد"];

export default function App() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [githubConnected, setGitHubConnected] = useState(false);
  const [tokenDraft, setTokenDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [initialCount, setInitialCount] = useState(50);
  const [partners, setPartners] = useState<string[]>(DEFAULT_PARTNERS);
  const [draftInitial, setDraftInitial] = useState("50");
  const [draftPartners, setDraftPartners] =
    useState<string[]>(DEFAULT_PARTNERS);

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [withdrawals, setWithdrawals] = useState<Withdrawal[]>([]);
  const [deaths, setDeaths] = useState<Death[]>([]);

  const [expDate, setExpDate] = useState(today());
  const [expItem, setExpItem] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [expPayer, setExpPayer] = useState(DEFAULT_PARTNERS[0]);

  const [wDate, setWDate] = useState(today());
  const [wPerson, setWPerson] = useState(DEFAULT_PARTNERS[0]);
  const [wCount, setWCount] = useState("");
  const [wWeight, setWWeight] = useState("");
  const [wNote, setWNote] = useState("");

  const [dDate, setDDate] = useState(today());
  const [dCount, setDCount] = useState("");
  const [dNote, setDNote] = useState("");

  const [confirmClear, setConfirmClear] = useState(false);

  async function connectToGitHub() {
    const token = tokenDraft.trim();
    if (!token) {
      setLoadError("أدخل رمز GitHub أولًا.");
      return;
    }

    setGitHubAccessToken(token);
    setLoading(true);
    setLoadError(null);
    try {
      await reloadAll();
      window.localStorage.setItem(GITHUB_TOKEN_STORAGE_KEY, token);
      setGitHubConnected(true);
      setTokenDraft("");
    } catch (error) {
      setGitHubAccessToken(null);
      setLoadError(
        error instanceof Error ? error.message : "تعذر الاتصال بـ GitHub.",
      );
    } finally {
      setLoading(false);
    }
  }

  function disconnectFromGitHub() {
    try {
      window.localStorage.removeItem(GITHUB_TOKEN_STORAGE_KEY);
    } catch {
      setLoadError("تعذر حذف الرمز المحفوظ من هذا المتصفح.");
      return;
    }
    setGitHubAccessToken(null);
    setGitHubConnected(false);
    setLoadError(null);
    setSettingsId(null);
    setInitialCount(50);
    setPartners(DEFAULT_PARTNERS);
    setDraftInitial("50");
    setDraftPartners(DEFAULT_PARTNERS);
    setExpenses([]);
    setWithdrawals([]);
    setDeaths([]);
  }

  async function reloadAll() {
    const [s, e, w, d] = await Promise.all([
      callApi("records.list", { collection: "settings" }),
      callApi("records.list", { collection: "expenses" }),
      callApi("records.list", { collection: "withdrawals" }),
      callApi("records.list", { collection: "deaths" }),
    ]);
    const sRec = (s.records || [])[0];
    if (sRec) {
      const v = sRec.value as SettingsValue;
      setSettingsId(sRec.id);
      const init = Number(v.initialCount) || 0;
      const parts =
        Array.isArray(v.partners) && v.partners.length
          ? v.partners.map(String)
          : DEFAULT_PARTNERS;
      setInitialCount(init);
      setPartners(parts);
      setDraftInitial(String(init));
      setDraftPartners(parts);
      if (parts[0]) {
        setExpPayer(parts[0]);
        setWPerson(parts[0]);
      }
    }
    setExpenses(
      (e.records || []).map((r: any) => ({
        id: r.id,
        ...(r.value as Omit<Expense, "id">),
      })),
    );
    setWithdrawals(
      (w.records || []).map((r: any) => ({
        id: r.id,
        ...(r.value as Omit<Withdrawal, "id">),
      })),
    );
    setDeaths(
      (d.records || []).map((r: any) => ({
        id: r.id,
        ...(r.value as Omit<Death, "id">),
      })),
    );
  }

  useEffect(() => {
    let active = true;
    (async () => {
      let savedToken: string | null;
      try {
        savedToken = window.localStorage.getItem(GITHUB_TOKEN_STORAGE_KEY);
      } catch {
        if (active) {
          setLoadError("تعذر الوصول إلى التخزين المحلي لحفظ رمز GitHub.");
          setLoading(false);
        }
        return;
      }

      if (!savedToken) {
        if (active) setLoading(false);
        return;
      }

      setTokenDraft(savedToken);
      setGitHubAccessToken(savedToken);
      try {
        await reloadAll();
        if (active) {
          setGitHubConnected(true);
          setTokenDraft("");
          setLoadError(null);
        }
      } catch (error) {
        if (active) {
          setGitHubAccessToken(null);
          setLoadError(
            error instanceof Error ? error.message : "تعذر الاتصال بـ GitHub.",
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const totals = useMemo(() => {
    const totalExpenses = expenses.reduce(
      (s, x) => s + (Number(x.amount) || 0),
      0,
    );
    const totalWeight = withdrawals.reduce(
      (s, x) => s + (Number(x.weight) || 0),
      0,
    );
    const totalWithdrawn = withdrawals.reduce(
      (s, x) => s + (Number(x.count) || 0),
      0,
    );
    const totalDead = deaths.reduce((s, x) => s + (Number(x.count) || 0), 0);
    const remaining = initialCount - totalWithdrawn - totalDead;
    const costPerKg = totalWeight > 0 ? totalExpenses / totalWeight : 0;
    return {
      totalExpenses,
      totalWeight,
      totalWithdrawn,
      totalDead,
      remaining,
      costPerKg,
    };
  }, [expenses, withdrawals, deaths, initialCount]);

  const settlement = useMemo(() => {
    return partners.map((name) => {
      const paid = expenses
        .filter((x) => x.payer === name)
        .reduce((s, x) => s + (Number(x.amount) || 0), 0);
      const weight = withdrawals
        .filter((x) => x.person === name)
        .reduce((s, x) => s + (Number(x.weight) || 0), 0);
      const cost = weight * totals.costPerKg;
      const diff = paid - cost;
      return { name, paid, weight, cost, diff };
    });
  }, [partners, expenses, withdrawals, totals.costPerKg]);

  async function saveSettings() {
    const cleaned = draftPartners.map((p) => p.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      setFormError("اكتب اسم شريك واحد على الأقل.");
      return;
    }
    const init = Number(draftInitial);
    if (!Number.isFinite(init) || init < 0) {
      setFormError("اكتب العدد الابتدائي بشكل صحيح.");
      return;
    }
    setFormError(null);
    setMessage(null);
    setSaving(true);
    try {
      const value = { initialCount: init, partners: cleaned };
      if (settingsId) {
        await callApi("records.replace", {
          collection: "settings",
          id: settingsId,
          value,
        });
      } else {
        const created: any = await callApi("records.create", {
          collection: "settings",
          value,
          idempotency_key: uid("settings"),
        });
        setSettingsId(created.id);
      }
      setInitialCount(init);
      setPartners(cleaned);
      if (cleaned[0]) {
        setExpPayer(cleaned[0]);
        setWPerson(cleaned[0]);
      }
      setMessage("تم حفظ الأسماء والعدد الابتدائي.");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "تعذر الحفظ");
    } finally {
      setSaving(false);
    }
  }

  async function addExpense() {
    const amount = Number(expAmount);
    if (
      !expDate ||
      !expItem.trim() ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !expPayer
    ) {
      setFormError(
        "أكمل بيانات المصروف: التاريخ والبند ومبلغ أكبر من صفر ومين دفع.",
      );
      return;
    }
    setFormError(null);
    setMessage(null);
    setSaving(true);
    try {
      const value = {
        date: expDate,
        item: expItem.trim(),
        amount,
        payer: expPayer,
      };
      const created: any = await callApi("records.create", {
        collection: "expenses",
        value,
        idempotency_key: uid("expense"),
      });
      setExpenses((p) => [{ id: created.id, ...value }, ...p]);
      setExpItem("");
      setExpAmount("");
      setExpDate(today());
      setMessage("تمت إضافة المصروف.");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "تعذر الإضافة");
    } finally {
      setSaving(false);
    }
  }

  async function addWithdrawal() {
    const count = Number(wCount);
    const weight = Number(wWeight);
    if (
      !wDate ||
      !wPerson ||
      !Number.isFinite(count) ||
      count <= 0 ||
      !Number.isFinite(weight) ||
      weight <= 0
    ) {
      setFormError(
        "أكمل بيانات السحب: التاريخ ومين سحب وعدد أكبر من صفر ووزن أكبر من صفر.",
      );
      return;
    }
    setFormError(null);
    setMessage(null);
    setSaving(true);
    try {
      const value = {
        date: wDate,
        person: wPerson,
        count,
        weight,
        note: wNote.trim(),
      };
      const created: any = await callApi("records.create", {
        collection: "withdrawals",
        value,
        idempotency_key: uid("withdrawal"),
      });
      setWithdrawals((p) => [{ id: created.id, ...value }, ...p]);
      setWCount("");
      setWWeight("");
      setWNote("");
      setWDate(today());
      setMessage("تمت إضافة السحب.");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "تعذر الإضافة");
    } finally {
      setSaving(false);
    }
  }

  async function addDeath() {
    const count = Number(dCount);
    if (!dDate || !Number.isFinite(count) || count <= 0) {
      setFormError("أكمل بيانات النافق: التاريخ وعدد أكبر من صفر.");
      return;
    }
    setFormError(null);
    setMessage(null);
    setSaving(true);
    try {
      const value = { date: dDate, count, note: dNote.trim() };
      const created: any = await callApi("records.create", {
        collection: "deaths",
        value,
        idempotency_key: uid("death"),
      });
      setDeaths((p) => [{ id: created.id, ...value }, ...p]);
      setDCount("");
      setDNote("");
      setDDate(today());
      setMessage("تمت إضافة النافق.");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "تعذر الإضافة");
    } finally {
      setSaving(false);
    }
  }

  async function deleteRow(collection: string, id: string) {
    setFormError(null);
    setMessage(null);
    try {
      await callApi("records.delete", { collection, id });
      if (collection === "expenses")
        setExpenses((p) => p.filter((x) => x.id !== id));
      if (collection === "withdrawals")
        setWithdrawals((p) => p.filter((x) => x.id !== id));
      if (collection === "deaths")
        setDeaths((p) => p.filter((x) => x.id !== id));
      setMessage("تم الحذف.");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "تعذر الحذف");
    }
  }

  async function clearAll() {
    setSaving(true);
    setFormError(null);
    try {
      const cols = ["expenses", "withdrawals", "deaths", "settings"];
      for (const col of cols) {
        const data: any = await callApi("records.list", { collection: col });
        for (const r of data.records || []) {
          await callApi("records.delete", { collection: col, id: r.id });
        }
      }
      setExpenses([]);
      setWithdrawals([]);
      setDeaths([]);
      setSettingsId(null);
      setInitialCount(50);
      setPartners(DEFAULT_PARTNERS);
      setDraftInitial("50");
      setDraftPartners(DEFAULT_PARTNERS);
      setConfirmClear(false);
      setMessage("تم مسح كل البيانات.");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "تعذر مسح البيانات");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      data-safe-area-inset-root
      dir="rtl"
      lang="ar"
      style={{
        boxSizing: "border-box",
        paddingTop: "var(--safe-area-inset-top)",
        minHeight: "100dvh",
        background: "var(--paper)",
        color: "#000",
      }}
    >
      <main
        style={{ maxWidth: 980, margin: "0 auto", padding: "16px 12px 40px" }}
      >
        <p style={{ margin: "0 0 4px", fontSize: 14, color: "#555" }}>
          دفتر الدورة المشتركة
        </p>
        <h1
          style={{
            fontSize: "clamp(24px, 6vw, 34px)",
            lineHeight: 1.25,
            margin: "0 0 18px",
            fontWeight: 900,
          }}
        >
          متابعة دورة الكتاكيت - السحب بالوزن
        </h1>

        <section
          style={{ border: "1px solid #9a9a9a", padding: 12, marginBottom: 16 }}
        >
          {githubConnected ? (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <p style={{ margin: 0 }}>
                متصل بـ GitHub؛ الرمز محفوظ في هذا المتصفح وسيتم الاتصال
                تلقائيًا عند فتح الصفحة.
              </p>
              <button className="btn-ghost" onClick={disconnectFromGitHub}>
                حذف الرمز وقطع الاتصال
              </button>
            </div>
          ) : (
            <>
              <h2 className="section-title">الاتصال بمستودع GitHub</h2>
              <p style={{ margin: "8px 0" }}>
                أنشئ Fine-grained personal access token للمستودع{" "}
                <strong>Do-2626/ktakeet</strong>، مع صلاحية{" "}
                <strong>Contents: Read and write</strong> فقط.
              </p>
              <p style={{ margin: "8px 0" }}>
                <a
                  href="https://github.com/settings/personal-access-tokens/new"
                  target="_blank"
                  rel="noreferrer"
                >
                  إنشاء رمز وصول محدود الصلاحيات
                </a>
              </p>
              <label
                htmlFor="github-token"
                style={{ display: "block", fontWeight: 700, marginTop: 12 }}
              >
                رمز GitHub
              </label>
              <input
                id="github-token"
                className="field"
                type="password"
                autoComplete="off"
                value={tokenDraft}
                onChange={(event) => setTokenDraft(event.target.value)}
                placeholder="github_pat_…"
              />
              <p style={{ margin: "8px 0", fontSize: 14, color: "#555" }}>
                سيُحفظ الرمز في هذا المتصفح فقط ليتم الاتصال تلقائيًا لاحقًا.
                التخزين غير مشفر؛ استخدم جهازًا موثوقًا ورمزًا محدود الصلاحيات.
                تنبيه: المستودع عام، لذا ملف البيانات نفسه سيكون مقروءًا للعامة.
              </p>
              <button
                className="btn-primary"
                style={{ width: "100%" }}
                onClick={connectToGitHub}
                disabled={loading}
              >
                {loading ? "جارٍ الاتصال…" : "اتصال وتحميل البيانات"}
              </button>
            </>
          )}
        </section>

        {loading && (
          <p style={{ border: "1px solid #9a9a9a", padding: 12 }}>
            جارٍ تحميل البيانات المحفوظة…
          </p>
        )}
        {loadError && (
          <div
            style={{ border: "1px solid #000", padding: 12, marginBottom: 16 }}
          >
            <p style={{ margin: 0 }}>
              تعذر تحميل البيانات المحفوظة: {loadError}
            </p>
            {githubConnected && (
              <button
                className="btn-ghost"
                style={{ marginTop: 10 }}
                onClick={() => {
                  setLoading(true);
                  reloadAll()
                    .then(() => setLoadError(null))
                    .catch((e) => setLoadError(e.message))
                    .finally(() => setLoading(false));
                }}
              >
                إعادة المحاولة
              </button>
            )}
          </div>
        )}
        {formError && (
          <p
            role="alert"
            style={{
              border: "1px solid #000",
              padding: 12,
              margin: "0 0 16px",
              fontWeight: 700,
            }}
          >
            {formError}
          </p>
        )}
        {message && (
          <p
            role="status"
            style={{
              border: "1px solid #9a9a9a",
              padding: 12,
              margin: "0 0 16px",
            }}
          >
            {message}
          </p>
        )}

        <fieldset
          disabled={!githubConnected}
          style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        >
          {/* 1 — البيانات الأساسية */}
          <section
            style={{
              borderTop: "2px solid #000",
              paddingTop: 14,
              marginBottom: 28,
            }}
          >
            <h2 className="section-title">البيانات الأساسية</h2>
            <label
              style={{ display: "block", marginTop: 16, fontWeight: 700 }}
              htmlFor="initial"
            >
              العدد الابتدائي للكتاكيت
            </label>
            <input
              id="initial"
              className="field"
              type="number"
              min="0"
              inputMode="numeric"
              value={draftInitial}
              onChange={(e) => setDraftInitial(e.target.value)}
            />
            <p style={{ fontWeight: 700, margin: "18px 0 8px" }}>
              أسماء الشركاء
            </p>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 10,
              }}
            >
              {draftPartners.map((name, i) => (
                <div key={i}>
                  <label
                    style={{ display: "block", fontSize: 14, color: "#555" }}
                    htmlFor={`partner-${i}`}
                  >
                    الشريك {i + 1}
                  </label>
                  <input
                    id={`partner-${i}`}
                    className="field"
                    value={name}
                    onChange={(e) => {
                      const next = [...draftPartners];
                      next[i] = e.target.value;
                      setDraftPartners(next);
                    }}
                  />
                </div>
              ))}
            </div>
            <button
              className="btn-primary"
              style={{ marginTop: 16, width: "100%" }}
              onClick={saveSettings}
              disabled={saving}
            >
              {saving ? "جارٍ الحفظ…" : "حفظ الأسماء"}
            </button>
          </section>

          {/* 2 — المصاريف */}
          <section
            style={{
              borderTop: "2px solid #000",
              paddingTop: 14,
              marginBottom: 28,
            }}
          >
            <h2 className="section-title">جدول المصاريف</h2>
            <div style={{ overflowX: "auto", marginTop: 14 }}>
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>اليوم</th>
                    <th>البند</th>
                    <th>المبلغ</th>
                    <th>مين دفع</th>
                    <th>حذف</th>
                  </tr>
                </thead>
                <tbody>
                  {expenses.length === 0 && (
                    <tr>
                      <td colSpan={5}>لا توجد مصاريف بعد.</td>
                    </tr>
                  )}
                  {expenses.map((x) => (
                    <tr key={x.id}>
                      <td>{x.date}</td>
                      <td>{x.item}</td>
                      <td>{fmt(x.amount)}</td>
                      <td>{x.payer}</td>
                      <td>
                        <button
                          className="btn-ghost"
                          style={{ minHeight: 38, padding: "4px 10px" }}
                          onClick={() => deleteRow("expenses", x.id)}
                        >
                          حذف
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div
              style={{
                border: "1px solid #9a9a9a",
                padding: 12,
                marginTop: 12,
              }}
            >
              <p style={{ margin: "0 0 10px", fontWeight: 700 }}>إضافة مصروف</p>
              <div className="form-grid">
                <div>
                  <label className="sr-only" htmlFor="exp-date">
                    تاريخ المصروف
                  </label>
                  <input
                    id="exp-date"
                    className="field"
                    type="date"
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="sr-only" htmlFor="exp-item">
                    البند
                  </label>
                  <input
                    id="exp-item"
                    className="field"
                    placeholder="البند"
                    value={expItem}
                    onChange={(e) => setExpItem(e.target.value)}
                  />
                </div>
                <div>
                  <label className="sr-only" htmlFor="exp-amount">
                    المبلغ
                  </label>
                  <input
                    id="exp-amount"
                    className="field"
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    placeholder="المبلغ"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                  />
                </div>
                <div>
                  <label className="sr-only" htmlFor="exp-payer">
                    مين دفع
                  </label>
                  <select
                    id="exp-payer"
                    className="field"
                    value={expPayer}
                    onChange={(e) => setExpPayer(e.target.value)}
                  >
                    {partners.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <button
                className="btn-primary"
                style={{ marginTop: 12, width: "100%" }}
                onClick={addExpense}
                disabled={saving}
              >
                إضافة
              </button>
            </div>
          </section>

          {/* 3 — السحب بالوزن */}
          <section
            style={{
              borderTop: "2px solid #000",
              paddingTop: 14,
              marginBottom: 28,
            }}
          >
            <h2 className="section-title">جدول السحب بالوزن</h2>
            <div style={{ overflowX: "auto", marginTop: 14 }}>
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>اليوم</th>
                    <th>مين سحب</th>
                    <th>عدد الفراخ</th>
                    <th>الوزن بالكيلو</th>
                    <th>ملاحظة</th>
                    <th>حذف</th>
                  </tr>
                </thead>
                <tbody>
                  {withdrawals.length === 0 && (
                    <tr>
                      <td colSpan={6}>لا يوجد سحب بعد.</td>
                    </tr>
                  )}
                  {withdrawals.map((x) => (
                    <tr key={x.id}>
                      <td>{x.date}</td>
                      <td>{x.person}</td>
                      <td>{fmtInt(x.count)}</td>
                      <td>{fmt(x.weight, 3)}</td>
                      <td>{x.note || "—"}</td>
                      <td>
                        <button
                          className="btn-ghost"
                          style={{ minHeight: 38, padding: "4px 10px" }}
                          onClick={() => deleteRow("withdrawals", x.id)}
                        >
                          حذف
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div
              style={{
                border: "1px solid #9a9a9a",
                padding: 12,
                marginTop: 12,
              }}
            >
              <p style={{ margin: "0 0 10px", fontWeight: 700 }}>إضافة سحب</p>
              <div className="form-grid">
                <div>
                  <label className="sr-only" htmlFor="w-date">
                    تاريخ السحب
                  </label>
                  <input
                    id="w-date"
                    className="field"
                    type="date"
                    value={wDate}
                    onChange={(e) => setWDate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="sr-only" htmlFor="w-person">
                    مين سحب
                  </label>
                  <select
                    id="w-person"
                    className="field"
                    value={wPerson}
                    onChange={(e) => setWPerson(e.target.value)}
                  >
                    {partners.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="sr-only" htmlFor="w-count">
                    عدد الفراخ
                  </label>
                  <input
                    id="w-count"
                    className="field"
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    placeholder="عدد الفراخ"
                    value={wCount}
                    onChange={(e) => setWCount(e.target.value)}
                  />
                </div>
                <div>
                  <label className="sr-only" htmlFor="w-weight">
                    الوزن بالكيلو
                  </label>
                  <input
                    id="w-weight"
                    className="field"
                    type="number"
                    min="0"
                    step="0.001"
                    inputMode="decimal"
                    placeholder="الوزن بالكيلو"
                    value={wWeight}
                    onChange={(e) => setWWeight(e.target.value)}
                  />
                </div>
                <div style={{ gridColumn: "1 / -1" }}>
                  <label className="sr-only" htmlFor="w-note">
                    ملاحظة
                  </label>
                  <input
                    id="w-note"
                    className="field"
                    placeholder="ملاحظة (اختياري)"
                    value={wNote}
                    onChange={(e) => setWNote(e.target.value)}
                  />
                </div>
              </div>
              <button
                className="btn-primary"
                style={{ marginTop: 12, width: "100%" }}
                onClick={addWithdrawal}
                disabled={saving}
              >
                إضافة
              </button>
            </div>
          </section>

          {/* 4 — النافق */}
          <section
            style={{
              borderTop: "2px solid #000",
              paddingTop: 14,
              marginBottom: 28,
            }}
          >
            <h2 className="section-title">جدول النافق</h2>
            <div style={{ overflowX: "auto", marginTop: 14 }}>
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>اليوم</th>
                    <th>العدد</th>
                    <th>ملاحظة</th>
                    <th>حذف</th>
                  </tr>
                </thead>
                <tbody>
                  {deaths.length === 0 && (
                    <tr>
                      <td colSpan={4}>لا يوجد نافق بعد.</td>
                    </tr>
                  )}
                  {deaths.map((x) => (
                    <tr key={x.id}>
                      <td>{x.date}</td>
                      <td>{fmtInt(x.count)}</td>
                      <td>{x.note || "—"}</td>
                      <td>
                        <button
                          className="btn-ghost"
                          style={{ minHeight: 38, padding: "4px 10px" }}
                          onClick={() => deleteRow("deaths", x.id)}
                        >
                          حذف
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div
              style={{
                border: "1px solid #9a9a9a",
                padding: 12,
                marginTop: 12,
              }}
            >
              <p style={{ margin: "0 0 10px", fontWeight: 700 }}>إضافة نافق</p>
              <div className="form-grid">
                <div>
                  <label className="sr-only" htmlFor="d-date">
                    تاريخ النافق
                  </label>
                  <input
                    id="d-date"
                    className="field"
                    type="date"
                    value={dDate}
                    onChange={(e) => setDDate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="sr-only" htmlFor="d-count">
                    العدد
                  </label>
                  <input
                    id="d-count"
                    className="field"
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    placeholder="العدد"
                    value={dCount}
                    onChange={(e) => setDCount(e.target.value)}
                  />
                </div>
                <div style={{ gridColumn: "1 / -1" }}>
                  <label className="sr-only" htmlFor="d-note">
                    ملاحظة
                  </label>
                  <input
                    id="d-note"
                    className="field"
                    placeholder="ملاحظة (اختياري)"
                    value={dNote}
                    onChange={(e) => setDNote(e.target.value)}
                  />
                </div>
              </div>
              <button
                className="btn-primary"
                style={{ marginTop: 12, width: "100%" }}
                onClick={addDeath}
                disabled={saving}
              >
                إضافة
              </button>
            </div>
          </section>

          {/* 5 — ملخص */}
          <section
            style={{
              borderTop: "2px solid #000",
              paddingTop: 14,
              marginBottom: 28,
            }}
          >
            <h2 className="section-title">ملخص الدورة</h2>
            <table className="summary-table" style={{ marginTop: 14 }}>
              <tbody>
                <tr>
                  <td>إجمالي المصاريف</td>
                  <td>{fmt(totals.totalExpenses)}</td>
                </tr>
                <tr>
                  <td>إجمالي الوزن المسحوب</td>
                  <td>{fmt(totals.totalWeight, 3)} كيلو</td>
                </tr>
                <tr>
                  <td>إجمالي النافق</td>
                  <td>{fmtInt(totals.totalDead)} فرخة</td>
                </tr>
                <tr>
                  <td>الفراخ المتبقية</td>
                  <td>{fmtInt(totals.remaining)} فرخة</td>
                </tr>
                <tr>
                  <td>تكلفة الكيلو</td>
                  <td>{fmt(totals.costPerKg)}</td>
                </tr>
              </tbody>
            </table>
            <p style={{ fontSize: 15, color: "#555", margin: "10px 0 0" }}>
              الفراخ المتبقية = الابتدائي ({fmtInt(initialCount)}) − المسحوب (
              {fmtInt(totals.totalWithdrawn)}) − النافق (
              {fmtInt(totals.totalDead)})
            </p>
          </section>

          {/* 6 — التسوية */}
          <section
            style={{
              borderTop: "2px solid #000",
              paddingTop: 14,
              marginBottom: 28,
            }}
          >
            <h2 className="section-title">جدول التسوية لكل فرد</h2>
            <div style={{ overflowX: "auto", marginTop: 14 }}>
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>الاسم</th>
                    <th>دفع كام</th>
                    <th>وزن سحبه</th>
                    <th>تكلفته عليه</th>
                    <th>الفرق</th>
                  </tr>
                </thead>
                <tbody>
                  {settlement.map((r) => (
                    <tr key={r.name}>
                      <td>
                        <strong>{r.name}</strong>
                      </td>
                      <td>{fmt(r.paid)}</td>
                      <td>{fmt(r.weight, 3)} كيلو</td>
                      <td>{fmt(r.cost)}</td>
                      <td>
                        {fmt(Math.abs(r.diff))}{" "}
                        {r.diff > 0 ? "ليه" : r.diff < 0 ? "عليه" : "متساوي"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p style={{ fontSize: 15, color: "#555", margin: "10px 0 0" }}>
              الفرق = دفع − تكلفة. “ليه” يعني له فلوس، و“عليه” يعني عليه فلوس.
            </p>
          </section>

          <section style={{ borderTop: "2px solid #000", paddingTop: 14 }}>
            {!confirmClear ? (
              <button
                className="btn-danger"
                style={{ width: "100%" }}
                onClick={() => setConfirmClear(true)}
              >
                مسح الكل
              </button>
            ) : (
              <div style={{ border: "1px solid #000", padding: 12 }}>
                <p style={{ margin: "0 0 12px", fontWeight: 700 }}>
                  هل أنت متأكد؟ سيتم مسح كل المصاريف والسحب والنافق والبيانات
                  الأساسية.
                </p>
                <div style={{ display: "flex", gap: 10 }}>
                  <button
                    className="btn-primary"
                    style={{ flex: 1 }}
                    onClick={clearAll}
                    disabled={saving}
                  >
                    {saving ? "جارٍ المسح…" : "نعم، امسح الكل"}
                  </button>
                  <button
                    className="btn-ghost"
                    style={{ flex: 1 }}
                    onClick={() => setConfirmClear(false)}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}
          </section>
        </fieldset>
      </main>
    </div>
  );
}
