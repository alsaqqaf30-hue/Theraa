-- THARAA migration 0002: ISO 4217 reference currencies (minor-unit exponents).
-- Kept identical to src/lib/money/currencies.ts (asserted by tests/integration/schema.test.ts).
INSERT INTO currencies (code, numeric_code, minor_unit, name_en, name_ar, symbol) VALUES
  ('AED', '784', 2, 'UAE Dirham', 'درهم إماراتي', 'د.إ'),
  ('SAR', '682', 2, 'Saudi Riyal', 'ريال سعودي', 'ر.س'),
  ('QAR', '634', 2, 'Qatari Riyal', 'ريال قطري', 'ر.ق'),
  ('KWD', '414', 3, 'Kuwaiti Dinar', 'دينار كويتي', 'د.ك'),
  ('BHD', '048', 3, 'Bahraini Dinar', 'دينار بحريني', 'د.ب'),
  ('OMR', '512', 3, 'Omani Rial', 'ريال عماني', 'ر.ع'),
  ('EGP', '818', 2, 'Egyptian Pound', 'جنيه مصري', 'ج.م'),
  ('JOD', '400', 3, 'Jordanian Dinar', 'دينار أردني', 'د.أ'),
  ('USD', '840', 2, 'US Dollar', 'دولار أمريكي', '$'),
  ('EUR', '978', 2, 'Euro', 'يورو', '€'),
  ('GBP', '826', 2, 'Pound Sterling', 'جنيه إسترليني', '£'),
  ('INR', '356', 2, 'Indian Rupee', 'روبية هندية', '₹'),
  ('PKR', '586', 2, 'Pakistani Rupee', 'روبية باكستانية', '₨'),
  ('JPY', '392', 0, 'Japanese Yen', 'ين ياباني', '¥')
ON CONFLICT (code) DO NOTHING;
