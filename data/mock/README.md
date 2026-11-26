# RxBridge Hybrid Mock Data & Bhopal Pharmacy Specification

> **Prototype Transparency Notice:**  
> This directory contains mock data and simulated operational models for the RxBridge hackathon prototype.
> - **Never represent synthetic pharmacies as verified real businesses or commercial partners.**
> - **Never represent simulated inventory as pharmacist-confirmed stock.**
> - All initial inventory stock is tagged `stock_source = "simulated"`.
> - All final prices presented to patients are estimates derived from standard catalog MRP and simulated discount tiers, not live pharmacist quotes.

---

## 1. Pharmacy Distribution & Archetypes

The Bhopal pharmacy dataset (`bhopal_pharmacies.json`) contains **exactly 20 pharmacies** distributed across 4 archetypes as specified in RxBridge architecture:

| Archetype | Count | Type | Target Role in Optimization |
| :--- | :---: | :--- | :--- |
| **Jan Aushadhi** | **3** | `jan_aushadhi` | Official Pradhan Mantri Bhartiya Janaushadhi Pariyojana (PMBI) Kendras. Carries 100% generic formulations with 50–85% price reductions compared to branded drugs. |
| **Chain** | **5** | `chemist` | Modern organized retail formats. Broad branded medicine depth, high reliability (92–97%), moderate standard discounts (5–8%), and consistent NTI drug stocking. |
| **Wholesale** | **4** | `chemist` | High-volume discount chemists. Deep chronic illness medicine inventory (hypertension, diabetes, cardiac) with aggressive bulk discounts (14–18%). |
| **Neighborhood** | **8** | `chemist` | Local community pharmacies serving residential and market pockets. Strong acute medicine coverage (fever, antibiotics, first aid) with high accessibility. |
| **Total** | **20** | — | **Balanced spatial spread across Central, South, North, East, and West Bhopal.** |

---

## 2. Data Provenance & Strict Public Evidence Audit

Every record in `bhopal_pharmacies.json` includes a `data_source` field:
- **`public_listing`**: Used ONLY when the pharmacy's physical existence, locality, and commercial identity are supported by an exact, verifiable, fully qualified HTTPS public website or official government registry.
- **`synthetic_demo`**: Used for all other simulated nodes to balance spatial coverage or archetype representation for prototype optimization testing without falsely claiming unverified business partnerships.

### Verified Grounding Audit (5 Public Listings, 15 Synthetic Demo Nodes)

| ID | Pharmacy Name | Archetype | `data_source` | Supported HTTPS Citation / Public Grounding |
| :--- | :--- | :--- | :--- | :--- |
| `00000000-0000-4000-8000-000000000001` | PMBJK Tulsi Nagar Kendra | `jan_aushadhi` | `public_listing` | `https://janaushadhi.gov.in/` (Official PMBI Store Locator: Shop 6, Tarun Bazar, Tulsi Nagar, Bhopal - 462003) |
| `00000000-0000-4000-8000-000000000002` | PMBJK Redcross Hospital Kendra | `jan_aushadhi` | `public_listing` | `https://janaushadhi.gov.in/` (Official PMBI Store Locator: Red Cross Hospital Campus, Shivaji Nagar, Link Road No. 1, Bhopal - 462016) |
| `00000000-0000-4000-8000-000000000003` | PMBJK Saket Nagar Kendra | `jan_aushadhi` | `public_listing` | `https://janaushadhi.gov.in/` (Official PMBI Store Locator: Opp AIIMS, Saket Nagar, Habibganj, Bhopal - 462024) |
| `00000000-0000-4000-8000-000000000004` | Moolchand Medico 24x7 (Simulated) | `chain` | `synthetic_demo` | Simulated chain pharmacy node based on New Market commercial cluster (prototype demonstration) |
| `00000000-0000-4000-8000-000000000005` | Tata 1mg Express Pharmacy | `chain` | `public_listing` | `https://www.1mg.com/` (Tata 1mg retail listing: Zone 1, MP Nagar, Bhopal - 462011) |
| `00000000-0000-4000-8000-000000000006` | Wellness Forever Chemist (Simulated) | `chain` | `synthetic_demo` | Simulated chain pharmacy node modeled after Arera Colony retail density (prototype demonstration) |
| `00000000-0000-4000-8000-000000000007` | Apollo Pharmacy Prototype Node | `chain` | `synthetic_demo` | Simulated chain node for southern Bhopal / Kolar Road coverage (prototype demonstration) |
| `00000000-0000-4000-8000-000000000008` | MedPlus Pharmacy Node | `chain` | `synthetic_demo` | Simulated chain node for eastern Bhopal / BHEL Indrapuri cluster (prototype demonstration) |
| `00000000-0000-4000-8000-000000000009` | DavaIndia Generic Pharmacy Hub | `wholesale` | `public_listing` | `https://www.davaindia.com/` (Davaindia Generic Pharmacy retail store: 10 No. Market, Arera Colony, Bhopal - 462016) |
| `00000000-0000-4000-8000-000000000010` | New Market Wholesale Chemist | `wholesale` | `synthetic_demo` | Simulated high-discount wholesale hub in central commercial district (prototype demonstration) |
| `00000000-0000-4000-8000-000000000011` | Bhopal Wholesale Medicos | `wholesale` | `synthetic_demo` | Simulated wholesale pharmacy in MP Nagar Zone 2 diagnostic belt (prototype demonstration) |
| `00000000-0000-4000-8000-000000000012` | Kolar Discount Chemist | `wholesale` | `synthetic_demo` | Simulated bulk discount chemist for southern suburban corridor (prototype demonstration) |
| `00000000-0000-4000-8000-000000000013` | Raj Chemist (Simulated) | `neighborhood` | `synthetic_demo` | Simulated neighborhood pharmacy node based on MP Nagar commercial area (prototype demonstration) |
| `00000000-0000-4000-8000-000000000014` | Kailash Medico (Simulated) | `neighborhood` | `synthetic_demo` | Simulated neighborhood pharmacy node based on 11 No. Stop market (prototype demonstration) |
| `00000000-0000-4000-8000-000000000015` | Asha Medical Store (Simulated) | `neighborhood` | `synthetic_demo` | Simulated neighborhood pharmacy node based on New Market retail area (prototype demonstration) |
| `00000000-0000-4000-8000-000000000016` | Shahpura Community Chemist | `neighborhood` | `synthetic_demo` | Simulated neighborhood pharmacy for Gulmohar / Shahpura lake area (prototype demonstration) |
| `00000000-0000-4000-8000-000000000017` | Saket Nagar Neighborhood Chemist | `neighborhood` | `synthetic_demo` | Simulated neighborhood pharmacy serving Saket Nagar outpatient footfall (prototype demonstration) |
| `00000000-0000-4000-8000-000000000018` | Lalghati Community Chemist | `neighborhood` | `synthetic_demo` | Simulated neighborhood pharmacy for northern VIP Road entry corridor (prototype demonstration) |
| `00000000-0000-4000-8000-000000000019` | Indrapuri Chemist & Druggist | `neighborhood` | `synthetic_demo` | Simulated local pharmacy for eastern Bhopal residential zone (prototype demonstration) |
| `00000000-0000-4000-8000-000000000020` | Bairagarh Community Chemist | `neighborhood` | `synthetic_demo` | Simulated neighborhood chemist for western Sant Hirdaram Nagar belt (prototype demonstration) |

---

## 3. Strict Clinical NTI Rules & P2 Substitution Boundaries

Under RxBridge safety regulations and P2 clinical rules:
1. **Normal Fulfillment (No Autonomous Substitution):**
   - The optimizer matches the exact `medicine_id` received in `PlanRequest["items"]`.
   - `allow_alternative = true` does NOT authorize silent autonomous substitution.
   - If the exact medicine is unavailable at a pharmacy, that pharmacy returns no quotation for the item (`null`), rather than replacing it with an unconfirmed substitute.
2. **Generic Saver Mode Exception (Explicit Alternative Exploration):**
   - In Generic Saver mode, the optimizer explicitly sets `exploreGenericAlternatives: true` to discover cost-saving generic (Jan Aushadhi) alternatives sharing the exact `composition_key`.
   - The returned quotation retains the original `requested_medicine_id` while returning the alternative's actual `quoted_medicine_id`, with `is_alternative: true`.
3. **Absolute NTI Lock:**
   - Any medicine with `is_nti: true` is NEVER substituted under any circumstances or in any optimizer mode.
   - Salt matching is completely bypassed for NTI medicines.

---

## 4. Database Schema Boundary Isolation

Mock provenance fields (`data_source`, `source_reference`) exist strictly for local audit and demonstration transparency.
When transferring pharmacy records to Supabase, the provider exposes `toShopRow()`, which cleanly strips mock metadata and outputs the exact `Database["public"]["Tables"]["shops"]["Insert"]` shape matching `schema.sql`.
