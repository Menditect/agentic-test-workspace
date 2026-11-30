---
schema_version: "2.1.0"
plan_id: "EP_CALC_DiscountPrimitive"
status: "DRAFT"
execution_target: "exploratory_plugin"
category: "Backend"
test_intent: "exploratory_robustness"
rollback: "Yes"
target_microflows:
  - "Sales.CALC_Discount"
spec_source:
  type: "model_baseline"
  reference: "Sales.CALC_Discount microflow AST (primitive parameters only)"
  summary: "Validates decimal discount calculation and empty string coupon handling on primitive parameters."
risks_covered:
  - risk: "Limited business context (model_baseline): incorrect rounding or calculation on zero/empty decimal inputs"
    mitigating_scenario: "#2"
  - risk: "Discount percentage exceeding 100% could yield negative price"
    mitigating_scenario: "#3"
---

# Execution Plan: Sales.CALC_Discount

## 1. Purpose & Scope
> [!WARNING]
> **Ground Truth Provenance Warning:** This plan is derived solely from the Mendix model (`spec_source.type: model_baseline`) without external business specifications. Verify expected values against domain requirements to avoid tautological assertions.

Validates primitive parameter boundary values (`BasePrice: Decimal`, `DiscountPct: Decimal`, `CouponCode: String`) for `Sales.CALC_Discount`. Because this microflow has **no Object-type parameters**, `PAT-07` object sentinel retrieves do not apply.

## 2. Component Under Test (AST Summary)
| Type | Qualified Name | Parameters / Role |
| :--- | :--- | :--- |
| Microflow | `Sales.CALC_Discount` | `BasePrice (Decimal)`, `DiscountPct (Decimal)`, `CouponCode (String)` -> `Decimal` |

## 3. Test Steps & Action Sequence
| # | Case | Step Action & Target | Input Handle | Output Handle | Parameters, Bindings & Initial Values | Embedded Assertions | Exec Settings | Pattern Tag |
| :-: | :--: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | Case 1 | `CallMicroflow` (`Sales.CALC_Discount`) | - | `DiscountedPrice` | `BasePrice = 100.00, DiscountPct = 10.00, CouponCode = 'SAVE10'` | `Assert Return Value == 90.00` | `None` / `Stop` | `PAT-14` |

## 4. Test Scenarios & Test Data (Variation Matrix)
| # | Step Target & Action | #1 (Standard 10%) | #2 (Empty Coupon & Zero Price) | #3 (Boundary 100% Cap) |
| :--- | :--- | :--- | :--- | :--- |
| - | Scenario Name | Standard 10% Discount | Empty Coupon & Zero Price | Boundary 100% Cap |
| - | Scenario Description | Normal positive inputs | Tests empty string and zero decimal primitive inputs | Tests upper boundary percentage |
| 1 | Step 1: Parameter BasePrice | `100.00` | `0.00` | `50.00` |
| 2 | Step 1: Parameter DiscountPct | `10.00` | `0.00` | `100.00` |
| 3 | Step 1: Parameter CouponCode | `'SAVE10'` | `empty` | `''` |
| 4 | Step 1: Assert Return Value | `90.00` | `0.00` | `0.00` |

## 5. Quality & Compliance (Pre-Approval Verification)
- **Rollback:** `Yes`
- **Exception Handling:** `None`

## 6. Verification Receipt
_Pending execution._
