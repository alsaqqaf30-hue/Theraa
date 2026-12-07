/**
 * Default chart of accounts and categories seeded into every new workspace
 * (M02-F02, M03-F03, M03-F05, M03-F06). Each workspace gets its own editable
 * copy; nothing is shared across tenants. System keys let checkpoint B find
 * the accounts used by opening balances, transfers, owner flows and FX.
 */
type LedgerClass = "asset" | "liability" | "equity" | "income" | "expense";

export interface LedgerTemplate {
  code: string;
  nameEn: string;
  nameAr: string;
  accountClass: LedgerClass;
  systemKey?: string;
  isControl?: boolean;
  parent?: string;
}

export interface CategoryTemplate {
  key: string;
  kind: "income" | "expense";
  nameEn: string;
  nameAr: string;
  spendingClass?: "essential" | "discretionary";
  children?: Omit<CategoryTemplate, "children" | "kind">[];
}

const COMMON_LEDGER: LedgerTemplate[] = [
  { code: "1000", nameEn: "Assets", nameAr: "الأصول", accountClass: "asset", isControl: true },
  { code: "1100", nameEn: "Cash and bank accounts", nameAr: "النقد والحسابات البنكية", accountClass: "asset", isControl: true, parent: "1000", systemKey: "cash_and_bank" },
  { code: "1800", nameEn: "Internal transfers in transit", nameAr: "تحويلات داخلية قيد التسوية", accountClass: "asset", parent: "1000", systemKey: "internal_transfer_clearing" },
  { code: "1900", nameEn: "Reimbursements receivable", nameAr: "مبالغ مستردة مستحقة", accountClass: "asset", parent: "1000", systemKey: "reimbursement_receivable" },
  { code: "2000", nameEn: "Liabilities", nameAr: "الالتزامات", accountClass: "liability", isControl: true },
  { code: "2100", nameEn: "Credit cards", nameAr: "البطاقات الائتمانية", accountClass: "liability", isControl: true, parent: "2000", systemKey: "credit_cards" },
  { code: "2200", nameEn: "Loans payable (principal)", nameAr: "قروض مستحقة (أصل الدين)", accountClass: "liability", parent: "2000", systemKey: "loan_principal" },
  { code: "3000", nameEn: "Equity", nameAr: "حقوق الملكية", accountClass: "equity", isControl: true },
  { code: "3100", nameEn: "Opening balance equity", nameAr: "حقوق ملكية الأرصدة الافتتاحية", accountClass: "equity", parent: "3000", systemKey: "opening_balance_equity" },
  { code: "4000", nameEn: "Income", nameAr: "الدخل", accountClass: "income", isControl: true, systemKey: "income" },
  { code: "4800", nameEn: "Foreign exchange gains", nameAr: "أرباح فروق العملة", accountClass: "income", parent: "4000", systemKey: "fx_gain" },
  { code: "5000", nameEn: "Expenses", nameAr: "المصروفات", accountClass: "expense", isControl: true, systemKey: "expense" },
  { code: "5800", nameEn: "Foreign exchange losses", nameAr: "خسائر فروق العملة", accountClass: "expense", parent: "5000", systemKey: "fx_loss" },
  { code: "5900", nameEn: "Bank and transfer fees", nameAr: "رسوم بنكية ورسوم تحويل", accountClass: "expense", parent: "5000", systemKey: "bank_fees" },
];

const BUSINESS_LEDGER: LedgerTemplate[] = [
  { code: "2300", nameEn: "Loans from owner", nameAr: "قروض من المالك", accountClass: "liability", parent: "2000", systemKey: "owner_loan" },
  { code: "2400", nameEn: "Reimbursements payable", nameAr: "مبالغ مستحقة السداد للمالك/الموظفين", accountClass: "liability", parent: "2000", systemKey: "reimbursement_payable" },
  { code: "3200", nameEn: "Owner capital contributions", nameAr: "مساهمات رأس مال المالك", accountClass: "equity", parent: "3000", systemKey: "owner_capital" },
  { code: "3300", nameEn: "Owner drawings and distributions", nameAr: "مسحوبات وتوزيعات المالك", accountClass: "equity", parent: "3000", systemKey: "owner_drawings" },
  { code: "3900", nameEn: "Retained earnings", nameAr: "الأرباح المحتجزة", accountClass: "equity", parent: "3000", systemKey: "retained_earnings" },
];

export function ledgerTemplateFor(kind: "personal" | "business" | "household"): LedgerTemplate[] {
  return kind === "business" ? [...COMMON_LEDGER, ...BUSINESS_LEDGER] : COMMON_LEDGER;
}

export const PERSONAL_CATEGORIES: CategoryTemplate[] = [
  { key: "salary", kind: "income", nameEn: "Salary", nameAr: "الراتب" },
  { key: "freelance", kind: "income", nameEn: "Freelance", nameAr: "العمل الحر" },
  { key: "rental_income", kind: "income", nameEn: "Rental income", nameAr: "دخل الإيجار" },
  { key: "project_income", kind: "income", nameEn: "Project income", nameAr: "دخل المشاريع" },
  { key: "other_income", kind: "income", nameEn: "Other income", nameAr: "دخل آخر" },
  {
    key: "housing", kind: "expense", nameEn: "Housing", nameAr: "السكن", spendingClass: "essential",
    children: [
      { key: "housing_rent", nameEn: "Rent", nameAr: "الإيجار", spendingClass: "essential" },
      { key: "housing_maintenance", nameEn: "Maintenance", nameAr: "الصيانة", spendingClass: "essential" },
    ],
  },
  { key: "utilities", kind: "expense", nameEn: "Utilities", nameAr: "الخدمات والفواتير", spendingClass: "essential" },
  { key: "groceries", kind: "expense", nameEn: "Groceries", nameAr: "البقالة", spendingClass: "essential" },
  {
    key: "transport", kind: "expense", nameEn: "Transport", nameAr: "المواصلات", spendingClass: "essential",
    children: [
      { key: "transport_fuel", nameEn: "Fuel", nameAr: "الوقود", spendingClass: "essential" },
      { key: "transport_tolls_parking", nameEn: "Tolls and parking", nameAr: "رسوم الطرق والمواقف", spendingClass: "essential" },
      { key: "transport_taxi", nameEn: "Taxi and ride-hailing", nameAr: "سيارات الأجرة", spendingClass: "discretionary" },
    ],
  },
  { key: "family_support", kind: "expense", nameEn: "Family support", nameAr: "دعم الأسرة", spendingClass: "essential" },
  { key: "childcare", kind: "expense", nameEn: "Childcare", nameAr: "رعاية الأطفال", spendingClass: "essential" },
  { key: "education", kind: "expense", nameEn: "Education", nameAr: "التعليم", spendingClass: "essential" },
  { key: "health", kind: "expense", nameEn: "Health", nameAr: "الصحة", spendingClass: "essential" },
  { key: "charity", kind: "expense", nameEn: "Charity and giving", nameAr: "الصدقات والعطاء" },
  { key: "dining", kind: "expense", nameEn: "Dining out", nameAr: "المطاعم", spendingClass: "discretionary" },
  { key: "shopping", kind: "expense", nameEn: "Shopping", nameAr: "التسوق", spendingClass: "discretionary" },
  { key: "entertainment", kind: "expense", nameEn: "Entertainment", nameAr: "الترفيه", spendingClass: "discretionary" },
  { key: "travel", kind: "expense", nameEn: "Travel", nameAr: "السفر", spendingClass: "discretionary" },
  { key: "subscriptions", kind: "expense", nameEn: "Subscriptions", nameAr: "الاشتراكات", spendingClass: "discretionary" },
  { key: "uncategorized_expense", kind: "expense", nameEn: "Uncategorized", nameAr: "غير مصنف" },
];

export const BUSINESS_CATEGORIES: CategoryTemplate[] = [
  { key: "service_revenue", kind: "income", nameEn: "Service revenue", nameAr: "إيرادات الخدمات" },
  { key: "product_revenue", kind: "income", nameEn: "Product sales", nameAr: "مبيعات المنتجات" },
  { key: "rental_revenue", kind: "income", nameEn: "Rental revenue", nameAr: "إيرادات الإيجار" },
  { key: "other_revenue", kind: "income", nameEn: "Other revenue", nameAr: "إيرادات أخرى" },
  { key: "payroll", kind: "expense", nameEn: "Payroll", nameAr: "الرواتب والأجور" },
  { key: "office_rent", kind: "expense", nameEn: "Rent", nameAr: "الإيجار" },
  { key: "marketing", kind: "expense", nameEn: "Marketing", nameAr: "التسويق" },
  { key: "business_utilities", kind: "expense", nameEn: "Utilities", nameAr: "المرافق" },
  { key: "suppliers", kind: "expense", nameEn: "Suppliers", nameAr: "الموردون" },
  { key: "professional_fees", kind: "expense", nameEn: "Professional fees", nameAr: "أتعاب مهنية" },
  { key: "licenses_government", kind: "expense", nameEn: "Licences and government fees", nameAr: "الرخص والرسوم الحكومية" },
  { key: "other_operating", kind: "expense", nameEn: "Other operating costs", nameAr: "تكاليف تشغيلية أخرى" },
  { key: "uncategorized_expense", kind: "expense", nameEn: "Uncategorized", nameAr: "غير مصنف" },
];

/** M24-F07: a family space starts from the personal list plus money members put in and pocket money. */
export const HOUSEHOLD_CATEGORIES: CategoryTemplate[] = [
  { key: "member_contributions", kind: "income", nameEn: "Family member contributions", nameAr: "مساهمات أفراد الأسرة" },
  ...PERSONAL_CATEGORIES.filter((c) => !["salary", "freelance", "project_income"].includes(c.key)),
  { key: "pocket_money", kind: "expense", nameEn: "Pocket money", nameAr: "مصروف الأبناء", spendingClass: "discretionary" },
];

export function categoryTemplateFor(kind: "personal" | "business" | "household"): CategoryTemplate[] {
  return kind === "business" ? BUSINESS_CATEGORIES : kind === "household" ? HOUSEHOLD_CATEGORIES : PERSONAL_CATEGORIES;
}
