/** The call greeting. It identifies the assistant and never contains an amount or balance. */
export function callScript(locale: "ar" | "en" = "ar") {
  return locale === "ar"
    ? { greeting: "مرحبًا، معك مساعد ثراء الآلي.", question: "هل صرفت شيئًا اليوم؟ قل المبلغ والفئة، أو قل: ما صرفت.", voicemail: "مرحبًا، معك مساعد ثراء. سنتابع معك لاحقًا داخل التطبيق." }
    : { greeting: "Hello, this is the THARAA automated assistant.", question: "Did you spend anything today? Say the amount and category, or say: nothing.", voicemail: "Hello, this is the THARAA assistant. We'll follow up in the app." };
}
