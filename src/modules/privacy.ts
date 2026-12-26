import crypto from "node:crypto";

export interface LgpdTargetNormalized {
  tenantId: string;
  documentoRaw: string;
  documentoDigits: string;
  emailNormalized: string;
  phoneDigits: string;
  phoneVariants: string[];
  subjectDigest: string;
  anonymizedLabel: string;
}

export const LGPD_REDACTED_MARKER = "[REDACTED_LGPD]";

const PRESERVED_FINANCIAL_OR_STRUCTURAL_KEYS = new Set([
  "id",
  "tenant_id",
  "tenantid",
  "numero",
  "order_number",
  "ordernumber",
  "data_pedido",
  "datapedido",
  "data",
  "data_emissao",
  "vencimento",
  "situacao",
  "situacao_id",
  "situacao_valor",
  "status",
  "status_detail",
  "total",
  "totalprodutos",
  "valor",
  "saldo",
  "amount",
  "transaction_amount",
  "net_received_amount",
  "fee_amount",
  "cbs_amount",
  "ibs_amount",
  "estimated_net_amount",
  "currency_id",
  "payment_method_id",
  "payment_type_id",
  "provider",
  "external_reference",
  "date_approved",
  "txid",
  "kind",
  "psp",
  "end_to_end_id",
  "fiscal_access_key",
  "nfe_chave",
  "nfe_numero",
  "created_at",
  "updated_at",
  "synced_at",
]);

const SCRUB_PII_KEYS = new Set([
  "cpf",
  "cnpj",
  "documento",
  "numerodocumento",
  "numero_documento",
  "contato_documento",
  "payer_document",
  "payerdocument",
  "debtor_document",
  "debtordocument",
  "identification",
  "email",
  "payer_email",
  "payeremail",
  "telefone",
  "celular",
  "fone",
  "phone",
  "whatsapp",
  "remotejid",
  "remote_jid",
  "nome",
  "name",
  "contato_nome",
  "contatonome",
  "debtor_name",
  "debtorname",
  "first_name",
  "last_name",
  "firstname",
  "lastname",
  "pushname",
  "endereco",
  "address",
  "logradouro",
  "bairro",
  "cep",
  "complemento",
  "message",
  "message_text",
  "messagetext",
  "text",
  "body",
  "conversation",
]);

const PERSON_PARENT_KEYS = new Set([
  "contato",
  "contact",
  "cliente",
  "customer",
  "payer",
  "devedor",
  "debtor",
  "destinatario",
  "buyer",
  "pagador",
  "recipient",
]);

const MASK_DOCUMENT_KEYS = new Set([
  "cpf",
  "cnpj",
  "documento",
  "numerodocumento",
  "numero_documento",
  "contato_documento",
  "payer_document",
  "payerdocument",
  "debtor_document",
  "debtordocument",
  "customerdocument",
]);

const MASK_EMAIL_KEYS = new Set([
  "email",
  "payer_email",
  "payeremail",
  "customeremail",
  "contato_email",
]);

const MASK_PHONE_KEYS = new Set([
  "telefone",
  "celular",
  "fone",
  "phone",
  "number",
  "whatsapp",
  "remotejid",
  "remote_jid",
  "customerphone",
]);

const MASK_DIRECT_NAME_KEYS = new Set([
  "contato_nome",
  "contatonome",
  "debtor_name",
  "debtorname",
  "customername",
  "customer_name",
  "payer_name",
  "payername",
  "pushname",
]);

export function normalizeDocumentDigits(raw?: string | null): string {
  if (!raw) return "";
  return raw.replace(/\D/g, "");
}

export function normalizeEmail(raw?: string | null): string {
  if (!raw) return "";
  return raw.trim().toLowerCase();
}

export function expandBrazilPhoneVariants(raw?: string | null): string[] {
  if (!raw) return [];
  const base = raw.trim().replace(/@.*$/, "");
  const digits = base.replace(/\D/g, "");
  if (digits.length < 8) return [];

  const set = new Set<string>([digits]);

  // Strip/add Brazil country code 55
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    const local = digits.slice(2);
    set.add(local);
    if (local.length === 11 && local[2] === "9") {
      const without9 = local.slice(0, 2) + local.slice(3);
      set.add(without9);
      set.add(`55${without9}`);
    } else if (local.length === 10) {
      const with9 = `${local.slice(0, 2)}9${local.slice(2)}`;
      set.add(with9);
      set.add(`55${with9}`);
    }
  } else if (digits.length === 10 || digits.length === 11) {
    set.add(`55${digits}`);
    if (digits.length === 11 && digits[2] === "9") {
      const without9 = digits.slice(0, 2) + digits.slice(3);
      set.add(without9);
      set.add(`55${without9}`);
    } else if (digits.length === 10) {
      const with9 = `${digits.slice(0, 2)}9${digits.slice(2)}`;
      set.add(with9);
      set.add(`55${with9}`);
    }
  }

  return Array.from(set);
}

export function normalizeLgpdTarget(input: {
  tenantId: string;
  documento?: string;
  email?: string;
  phone?: string;
}): LgpdTargetNormalized {
  const tenantId = input.tenantId.trim() || "default";
  const documentoRaw = (input.documento ?? "").trim();
  const documentoDigits = normalizeDocumentDigits(documentoRaw);
  const emailNormalized = normalizeEmail(input.email);
  const phoneVariants = expandBrazilPhoneVariants(input.phone);
  const phoneDigits = phoneVariants[0] ?? "";

  if (!documentoDigits && !emailNormalized && phoneVariants.length === 0) {
    throw new Error(
      "Provide at least one valid identifier ('documento', 'email', or 'phone') for LGPD anonymization."
    );
  }

  const canonicalSubject = JSON.stringify({
    tenantId,
    documento: documentoDigits,
    email: emailNormalized,
    phone: phoneDigits,
  });
  const subjectDigest = `sha256:${crypto
    .createHash("sha256")
    .update(canonicalSubject)
    .digest("hex")}`;
  const anonymizedLabel = `ANON-${subjectDigest.slice(7, 17)}`;

  return {
    tenantId,
    documentoRaw,
    documentoDigits,
    emailNormalized,
    phoneDigits,
    phoneVariants,
    subjectDigest,
    anonymizedLabel,
  };
}

export function formatCpfDigits(digits: string): string | null {
  if (digits.length !== 11) return null;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

export function formatCnpjDigits(digits: string): string | null {
  if (digits.length !== 14) return null;
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12, 14)}`;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildTargetReplacementPatterns(
  target: LgpdTargetNormalized,
  matchedNames: readonly string[]
): RegExp[] {
  const patterns: RegExp[] = [];
  const seen = new Set<string>();
  const addLiteral = (raw: string, caseInsensitive = true) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length < 3) return;
    const key = caseInsensitive ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    patterns.push(new RegExp(escapeRegExp(trimmed), caseInsensitive ? "gi" : "g"));
  };

  if (target.documentoDigits) {
    addLiteral(target.documentoDigits, false);
    const formattedCpf = formatCpfDigits(target.documentoDigits);
    if (formattedCpf) addLiteral(formattedCpf, false);
    const formattedCnpj = formatCnpjDigits(target.documentoDigits);
    if (formattedCnpj) addLiteral(formattedCnpj, false);
    // Flexible punctuation match for document digits
    if (target.documentoDigits.length === 11) {
      const d = target.documentoDigits;
      patterns.push(
        new RegExp(
          `${d.slice(0, 3)}[.\\s-]?${d.slice(3, 6)}[.\\s-]?${d.slice(6, 9)}[.\\s-]?${d.slice(9, 11)}`,
          "g"
        )
      );
    } else if (target.documentoDigits.length === 14) {
      const d = target.documentoDigits;
      patterns.push(
        new RegExp(
          `${d.slice(0, 2)}[.\\s-]?${d.slice(2, 5)}[.\\s-]?${d.slice(5, 8)}[/.\\s-]?${d.slice(8, 12)}[.\\s-]?${d.slice(12, 14)}`,
          "g"
        )
      );
    }
  }
  if (target.documentoRaw) {
    addLiteral(target.documentoRaw, true);
  }
  if (target.emailNormalized) {
    addLiteral(target.emailNormalized, true);
  }
  for (const variant of target.phoneVariants) {
    addLiteral(variant, false);
    // Match formatted phone numbers containing the same digits
    if (variant.length >= 10) {
      const flex = variant.split("").join("[\\s().+-]*");
      patterns.push(new RegExp(flex, "g"));
    }
  }
  for (const name of matchedNames) {
    if (name && !name.startsWith("ANON-") && name !== LGPD_REDACTED_MARKER) {
      addLiteral(name, true);
    }
  }

  return patterns;
}

export function scrubRawJsonForLgpd(
  rawJson: string,
  target: LgpdTargetNormalized,
  matchedNames: readonly string[] = []
): string {
  const patterns = buildTargetReplacementPatterns(target, matchedNames);
  const scrubString = (str: string): string => {
    let out = str;
    for (const re of patterns) {
      out = out.replace(re, LGPD_REDACTED_MARKER);
    }
    return out;
  };

  const walk = (node: unknown, keyLower = "", parentKeyLower = ""): unknown => {
    if (node === null || node === undefined) return node;
    if (typeof node === "number" || typeof node === "boolean") return node;
    if (typeof node === "string") {
      if (keyLower && !PRESERVED_FINANCIAL_OR_STRUCTURAL_KEYS.has(keyLower)) {
        if (SCRUB_PII_KEYS.has(keyLower)) {
          if (
            keyLower === "nome" ||
            keyLower === "name" ||
            keyLower === "contato_nome" ||
            keyLower === "contatonome" ||
            keyLower === "debtor_name" ||
            keyLower === "debtorname"
          ) {
            return target.anonymizedLabel;
          }
          return LGPD_REDACTED_MARKER;
        }
        if (
          (keyLower === "number" || keyLower === "value") &&
          (parentKeyLower === "identification" ||
            parentKeyLower === "phone" ||
            parentKeyLower === "payer" ||
            parentKeyLower === "contato")
        ) {
          return LGPD_REDACTED_MARKER;
        }
      }
      return scrubString(node);
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item, keyLower, parentKeyLower));
    }
    if (typeof node === "object") {
      const obj = node as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        const lower = k.toLowerCase();
        out[k] = walk(v, lower, keyLower);
      }
      if (!keyLower && !parentKeyLower) {
        out._lgpdAnonymized = true;
      }
      return out;
    }
    return node;
  };

  let result: string;
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const scrubbed = walk(parsed);
    result = JSON.stringify(scrubbed);
  } catch {
    result = scrubString(rawJson);
  }

  // Final defense-in-depth pass to guarantee zero residual PII substrings
  return scrubString(result);
}

// --- MCP PII Masking Mode (SIDECAR_MCP_MASK_PII=true) ---

export function maskDocumentValue(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11) {
    return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
  }
  if (digits.length === 14) {
    return `**.${digits.slice(2, 5)}.${digits.slice(5, 8)}/****-**`;
  }
  if (digits.length >= 6) {
    return `${"*".repeat(Math.max(2, digits.length - 4))}${digits.slice(-4)}`;
  }
  return "***";
}

export function maskEmailValue(raw: string): string {
  const trimmed = raw.trim();
  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 0) return trimmed;
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.length > 1 ? local.slice(0, 1) : "*";
  return `${visible}***@${domain}`;
}

export function maskPhoneValue(raw: string): string {
  const trimmed = raw.trim();
  const jidSuffixMatch = trimmed.match(/(@[a-zA-Z0-9.-]+)$/);
  const suffix = jidSuffixMatch ? jidSuffixMatch[1] : "";
  const core = suffix ? trimmed.slice(0, -suffix.length) : trimmed;
  const digits = core.replace(/\D/g, "");
  if (digits.length < 8) return trimmed;
  const prefix = digits.slice(0, digits.startsWith("55") ? 4 : 2);
  const tail = digits.slice(-4);
  const hiddenLen = Math.max(3, digits.length - prefix.length - tail.length);
  return `${prefix}${"*".repeat(hiddenLen)}${tail}${suffix}`;
}

export function maskPersonNameValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("ANON-") || trimmed === LGPD_REDACTED_MARKER) {
    return trimmed;
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return trimmed;
  return parts
    .map((part, idx) => {
      if (idx === 0) {
        return part.length <= 2 ? `${part[0]}*` : `${part.slice(0, 2)}***`;
      }
      return `${part[0]}***`;
    })
    .join(" ");
}

const FORMATTED_CPF_RE = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g;
const FORMATTED_CNPJ_RE = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;
const EMAIL_IN_TEXT_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const WHATSAPP_JID_RE = /\b\d{10,15}@(?:s\.whatsapp\.net|lid)\b/g;
const BR_PHONE_IN_TEXT_RE = /(?:\+?55[\s.-]?)?(?:\(\d{2}\)[\s.-]?|\b\d{2}[\s.-])\d{4,5}[\s.-]\d{4}\b/g;

export function maskPiiInText(text: string): string {
  let out = text;
  out = out.replace(WHATSAPP_JID_RE, (m) => maskPhoneValue(m));
  out = out.replace(EMAIL_IN_TEXT_RE, (m) => maskEmailValue(m));
  out = out.replace(FORMATTED_CNPJ_RE, (m) => maskDocumentValue(m));
  out = out.replace(FORMATTED_CPF_RE, (m) => maskDocumentValue(m));
  out = out.replace(BR_PHONE_IN_TEXT_RE, (m) => maskPhoneValue(m));
  return out;
}

export function maskPiiValue(value: unknown, keyLower = "", parentKeyLower = ""): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (!value) return value;
    if (MASK_DOCUMENT_KEYS.has(keyLower)) {
      return maskDocumentValue(value);
    }
    if (MASK_EMAIL_KEYS.has(keyLower)) {
      return maskEmailValue(value);
    }
    if (MASK_PHONE_KEYS.has(keyLower)) {
      return maskPhoneValue(value);
    }
    if (
      MASK_DIRECT_NAME_KEYS.has(keyLower) ||
      ((keyLower === "nome" || keyLower === "name") && PERSON_PARENT_KEYS.has(parentKeyLower))
    ) {
      return maskPersonNameValue(value);
    }
    return maskPiiInText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskPiiValue(item, keyLower, parentKeyLower));
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      const lower = k.toLowerCase();
      out[k] = maskPiiValue(v, lower, keyLower);
    }
    return out;
  }
  return value;
}

export function maskMcpToolTextOutput(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    const masked = maskPiiValue(parsed);
    return JSON.stringify(masked, null, 2);
  } catch {
    return maskPiiInText(text);
  }
}
