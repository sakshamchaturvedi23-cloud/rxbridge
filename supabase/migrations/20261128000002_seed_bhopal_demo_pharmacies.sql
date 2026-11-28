-- =====================================================================
-- Seed: 20 Bhopal Demo Pharmacies
-- Target Table: public.shops
-- Source: data/mock/bhopal_pharmacies.json
-- Rationale:
--   Seeds the 20 Bhopal pharmacies required for multi-stop route optimization
--   and pharmacist verification queue testing.
--
-- Safety & Integrity Guardrails:
--   1. Idempotent: Uses 'on conflict (id) do nothing' so rerunning never
--      overwrites existing pharmacy records or creates duplicate rows.
--   2. Strict Schema Compliance: Maps ONLY to actual columns in public.shops
--      (id, name, shop_type, archetype, address, lat, lng, default_discount_pct,
--       reliability_score, total_requests, confirmed_requests).
--      Strips mock-only metadata ('data_source', 'source_reference').
--   3. Explicit Demo / Simulated Designation:
--      All names are explicitly labeled with '(Demo)', '(Simulated)', or
--      'Prototype Node'.
--   4. No False Claims:
--      - Does NOT mark pharmacies as commercially verified partners.
--      - Does NOT claim live inventory (all inventory remains simulated).
--   5. Security:
--      Preserves public.shops RLS ('shops_read' for authenticated users).
-- =====================================================================

insert into public.shops (
  id,
  name,
  shop_type,
  archetype,
  address,
  lat,
  lng,
  default_discount_pct,
  reliability_score,
  total_requests,
  confirmed_requests
) values
  (
    '00000000-0000-4000-8000-000000000001',
    'PMBJK Tulsi Nagar Kendra (Demo)',
    'jan_aushadhi',
    'jan_aushadhi',
    'Shop No. 6, Tarun Bazar, Tulsi Nagar, Bhopal, MP 462003',
    23.2384,
    77.4121,
    0.00,
    94.00,
    50,
    47
  ),
  (
    '00000000-0000-4000-8000-000000000002',
    'PMBJK Redcross Hospital Kendra (Demo)',
    'jan_aushadhi',
    'jan_aushadhi',
    'Redcross Hospital Campus, 1464 Shivaji Nagar, Link Road No. 1, Bhopal, MP 462016',
    23.2272,
    77.4208,
    0.00,
    96.00,
    75,
    72
  ),
  (
    '00000000-0000-4000-8000-000000000003',
    'PMBJK Saket Nagar Kendra (Demo)',
    'jan_aushadhi',
    'jan_aushadhi',
    'No. 5, Main Road, Opposite AIIMS Road, Saket Nagar, Habibganj, Bhopal, MP 462024',
    23.2085,
    77.4526,
    0.00,
    93.00,
    60,
    56
  ),
  (
    '00000000-0000-4000-8000-000000000004',
    'Moolchand Medico 24x7 (Simulated)',
    'chemist',
    'chain',
    'No. 3, TT Nagar, Opposite Apex Bank, New Market, Bhopal, MP 462003',
    23.2325,
    77.3998,
    5.00,
    97.00,
    120,
    116
  ),
  (
    '00000000-0000-4000-8000-000000000005',
    'Tata 1mg Express Pharmacy (Demo)',
    'chemist',
    'chain',
    'Plot 14, Main Road, Zone-1, Maharana Pratap Nagar, Bhopal, MP 462011',
    23.2355,
    77.436,
    8.00,
    95.00,
    85,
    81
  ),
  (
    '00000000-0000-4000-8000-000000000006',
    'Wellness Forever Chemist (Simulated)',
    'chemist',
    'chain',
    'Near 11 No. Bus Stop, E-3 Arera Colony, Bhopal, MP 462016',
    23.2065,
    77.4385,
    7.00,
    94.00,
    90,
    85
  ),
  (
    '00000000-0000-4000-8000-000000000007',
    'Apollo Pharmacy Prototype Node',
    'chemist',
    'chain',
    'Danish Kunj, Kolar Main Road, Bhopal, MP 462042',
    23.178,
    77.418,
    6.00,
    93.00,
    45,
    42
  ),
  (
    '00000000-0000-4000-8000-000000000008',
    'MedPlus Pharmacy Node (Simulated)',
    'chemist',
    'chain',
    'Sector A, Main Commercial Road, Indrapuri, Bhopal, MP 462022',
    23.251,
    77.472,
    8.00,
    92.00,
    55,
    51
  ),
  (
    '00000000-0000-4000-8000-000000000009',
    'DavaIndia Generic Pharmacy Hub (Demo)',
    'chemist',
    'wholesale',
    'Near 10 No. Market, E-3, Arera Colony, Bhopal, MP 462016',
    23.214,
    77.432,
    15.00,
    91.00,
    80,
    73
  ),
  (
    '00000000-0000-4000-8000-000000000010',
    'New Market Wholesale Chemist (Simulated)',
    'chemist',
    'wholesale',
    'Wholesale Market Lane, New Market, TT Nagar, Bhopal, MP 462003',
    23.231,
    77.398,
    18.00,
    88.00,
    65,
    57
  ),
  (
    '00000000-0000-4000-8000-000000000011',
    'Bhopal Wholesale Medicos (Simulated)',
    'chemist',
    'wholesale',
    'Zone-2, Maharana Pratap Nagar, Near Sargam Cinema, Bhopal, MP 462011',
    23.232,
    77.439,
    16.00,
    89.00,
    70,
    62
  ),
  (
    '00000000-0000-4000-8000-000000000012',
    'Kolar Discount Chemist (Simulated)',
    'chemist',
    'wholesale',
    'Sarvadharm Colony Main Road, Kolar Road, Bhopal, MP 462042',
    23.185,
    77.422,
    14.00,
    87.00,
    50,
    44
  ),
  (
    '00000000-0000-4000-8000-000000000013',
    'Raj Chemist (Simulated)',
    'chemist',
    'neighborhood',
    'Plot 17, Zone-1, Maharana Pratap Nagar, Bhopal, MP 462011',
    23.234,
    77.4345,
    0.00,
    91.00,
    40,
    36
  ),
  (
    '00000000-0000-4000-8000-000000000014',
    'Kailash Medico (Simulated)',
    'chemist',
    'neighborhood',
    'Shop No. 6, Sarva Dharm Mandir Market, 11 No. Bus Stop, Arera Colony, Bhopal, MP 462016',
    23.208,
    77.439,
    2.00,
    92.00,
    45,
    41
  ),
  (
    '00000000-0000-4000-8000-000000000015',
    'Asha Medical Store (Simulated)',
    'chemist',
    'neighborhood',
    'Shop No. 36, New Market, TT Nagar, Bhopal, MP 462003',
    23.233,
    77.401,
    0.00,
    90.00,
    50,
    45
  ),
  (
    '00000000-0000-4000-8000-000000000016',
    'Shahpura Community Chemist (Simulated)',
    'chemist',
    'neighborhood',
    'Near Gulmohar Market, Sector B, Shahpura, Bhopal, MP 462039',
    23.195,
    77.429,
    3.00,
    89.00,
    35,
    31
  ),
  (
    '00000000-0000-4000-8000-000000000017',
    'Saket Nagar Neighborhood Chemist (Simulated)',
    'chemist',
    'neighborhood',
    'Near AIIMS Gate 2, Sector 2B, Saket Nagar, Bhopal, MP 462024',
    23.212,
    77.449,
    0.00,
    90.00,
    38,
    34
  ),
  (
    '00000000-0000-4000-8000-000000000018',
    'Lalghati Community Chemist (Simulated)',
    'chemist',
    'neighborhood',
    'VIP Road Square, Lalghati, Bhopal, MP 462030',
    23.279,
    77.375,
    0.00,
    88.00,
    30,
    26
  ),
  (
    '00000000-0000-4000-8000-000000000019',
    'Indrapuri Chemist & Druggist (Simulated)',
    'chemist',
    'neighborhood',
    'Sector C, Raisen Road, Indrapuri, Bhopal, MP 462022',
    23.249,
    77.469,
    2.00,
    91.00,
    42,
    38
  ),
  (
    '00000000-0000-4000-8000-000000000020',
    'Bairagarh Community Chemist (Simulated)',
    'chemist',
    'neighborhood',
    'Main Road, Sant Hirdaram Nagar (Bairagarh), Bhopal, MP 462030',
    23.268,
    77.345,
    0.00,
    89.00,
    36,
    32
  )
on conflict (id) do nothing;
