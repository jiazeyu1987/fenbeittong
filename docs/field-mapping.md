# Field Mapping

| ERP field | Offline reimbursement / 费用明细 | Online monthly settlement / 企业账单 |
|---|---|---|
| source header | 费用报销 | 结算入账 |
| document type | 报销单类型 | 事由 |
| document number | 报销单号 | 账单编号 |
| reason | 报销事由 | 结算月 + 提交人姓名 + 业务线 |
| application date | 提交日期 | 预订/退票/下单日期时间 |
| applicant | 提交人姓名 | 预订/下单/用餐人 |
| request department | 审批部门/项目 | 费用归属部门 |
| request organization | 公司主体 | 自定义字段1 |
| reimbursement total | 报销金额 | 应还款总金额 |
| expense item | 费用类别 | 费用类别/业务类别 |
| request/refund total | 费用明细报销金额合计 | blank |
| source document status | 单据状态 | blank |
| expense organization | 公司主体 | 自定义字段1 |
| payment amount | 企业支付金额 `company_pay_price` | 应还款总金额 |
| tax amount | 本次拆分税额 | 参考可抵扣总金额 |
| excluding-tax amount | 本次拆分不含税金额 | 参考不可抵扣金额 |
| business line | blank | 业务线 |
| start location (`F_PAEZ_Text`) | 出发地 | 出发城市 / 下单城市 / 取车城市 |
| destination (`F_ora_Text`) | 目的地 | 到达城市 / 入住城市 / 目的城市 / 还车城市 |
| traffic type (`F_PAEZ_Text1`) | blank | 交通类业务线（用车、机票、火车） |
| purpose (`FRemark`) | 费用描述 | 订单关联申请单的 `apply_reason`（例如“商务洽谈”） |
| expense department (`FExpenseDeptEntryID`) | 费用归属部门名称 | 预订 / 下单 / 用餐人直属部门 |

For Puhui organization `886`, Fenbeitong 技术部 (`9565056221672`) defaults to
Kingdee 研发部 (`BM000008`). This mapping uses the source department number
and leaves the separate 市场技术部 mapping unchanged.

Online settlement details are kept as signed rows. Refunds remain negative and
value-added service charges remain independent rows; neither is merged into the
original travel or dining line. All bills use ordinary expense reimbursement
`FYBXD001_SYS` with `FIsNegtiv: false`, regardless of the bill total.
`FLOCNOTAXAMOUNT` (不含税金额本位币) and the account's custom 不含税金额 field, when present,
follow each source row's 报销金额 sign. A zero-gross row preserves its source split.
The same `QueryBusinessInfo` response used for 提交日期 identifies the writable
amount field named 不含税金额 in `FEntity`. Save uses its Key and View uses its
PropertyName. `F_ora_Decimal_qtr` belongs to the local template. If metadata
contains only the two standard amount fields `FTaxSubmitAmt` and `FLOCNOTAXAMOUNT`
and no custom net column, both standard fields are still verified. Ambiguous
or locked mappings stop Save. A missing mapped value in View remains pending.
The full Save sends signed amounts. Kingdee displays `FTaxSubmitAmt` (费用金额)
as a positive magnitude for refunds. Verification accepts that magnitude only
when it matches the refund's net amount and checks all mapped signed untaxed fields
independently. Never patch 费用金额. Doing so can recalculate the gross amount,
tax and bill total with positive signs. If the only discrepancies are exact sign
reversals in the untaxed fields, Save updates the affected fields on the same FID and entry
IDs with entry filling disabled, then verifies all fields again. A changed
magnitude, a missing entry ID or another mismatched field stops the correction.
A partially applied correction remains pending verification.
`business line + source detail id` identifies the source row, while every row
must satisfy `enterprise payment = tax + excluding tax` in the source data.
The online ERP payload never substitutes missing dates, locations, purpose, tax, or
excluding-tax values. Source-provided blank cells stay blank.

`FDate` takes the offline final approval time (including `complete_time`) or online enterprise bill date. Before a real preview/save, `QueryBusinessInfo` resolves the unique writable date field named 提交日期 in the selected account. Both `FBillHead` and `FEntity` are supported; the field key is used on Save and its property name on View. Missing, ambiguous or locked fields stop the operation before Save. The local test account's `FEntity[].F_ora_Date_83g` is not assumed to exist in production. Metadata is cached for ten minutes per service, account, user and organization, and failed queries are not cached.

Save verification compares the application date and every submission date with the source. A dropped/different value reports its field path, sent value and read-back value. A successful Save followed by a mismatch or failed View keeps the original FID/number and is shown as 已保存ERP·待核对, separately from unsaved failures. This also covers organization/applicant, source-type and payment-option verification errors after Save. Retry updates the original FID; a matching header alone never clears pending date verification. Source orders grouped into one bill share a queue per target service/account/organization/bill for prepare and save. A failed operation releases its queue so another queued source order can proceed.

The offline CLI `node scripts/diagnose-source-dates.js --state <state.json> --bill <sourceBillNumber>` diagnoses the legacy date fields used by release `3a173f9` without contacting Kingdee or modifying the file.

Untaxed amount verification failures include the detail row, expected/read-back amounts and correction stage in the workbench error message. `erpUntaxedDiagnostic` in the process record and operation log preserves the initial mismatches, whether a correction was attempted, the affected entry IDs and the correction response's error fields/messages. This distinguishes an ineligible mismatch, a rejected or interrupted correction, and a successful correction response followed by a failed read-back check. Diagnostics are collected on subsequent saves/updates; they do not reconstruct past requests. Successful verification clears pending diagnostics. No authentication headers or full request bodies are added to this diagnostic object.

The workbench shows these dates as 终审日期 and 提交日期. `FProposerID`, `FRequestDeptID`, `FOrgID`, `FExpenseOrgId`, totals and `FEntity` fields receive the mapped values. Employee lookup must find the exact employee in the target organization before saving; a missing lookup never falls back to a raw source employee code. Kingdee's `FDocumentStatus` remains `Z` (draft) in the Save request. Local runs write the business line to `FEntity[].F_ora_Text_83g`. Production runs (`NODE_ENV=production`) write to `FEntity[].F_WSGV_Text_qtr`; this explicit production mapping is unchanged. Save verification reads the same field that was written. Missing source business-line values remain blank.

For offline reimbursements, the ledger, CSV and Kingdee expense entries use
`expenses[].total_amount` for both 报销金额 and 申请退/付款金额. Each request
entry uses the corresponding expense gross. The three request header amounts
(`FReqAmountSum`, `FLocReqAmountSum`, `FReqPayReFoundAmountSum`) use the sum of those
entries. Department attribution remains available for reference. The existing
retry without a payment request still clears request amounts when the employee
bank details are missing. Expense tax and net values take priority, including explicit
zero. Missing fields use the corresponding invoice amounts. Sum a field only
when every participating invoice supplies it. Skip explicitly unused invoices.
Keep the selected tax for partial use without prorating. If net is missing or
does not balance, calculate net in cents as gross minus tax. The ledger labels
invoice amounts 发票金额 and derived net amounts 已计算. For an offline expense
with no linked invoice and both split fields blank, use zero tax (默认零税额)
and the expense gross as net, including the custom Kingdee net field. In other
cases without a tax value, leave the ERP tax split unset. Receipt fields retain the original
invoice values. Incomplete tax splits leave both tax and net totals unset in
the preview. Explicit zero tax remains zero. A missing expense amount stays
blank in the ledger and CSV and fails validation before ERP generation.

When an offline payment bill lacks a source number, match the employee, date
and reimbursement total (`FExpAmountSum`, then `FReqReimbAmountSum`). The
request amount on older bills may reflect department attribution. Use it only for
legacy records missing those totals or when the payment request is disabled.
Explicit source references still take precedence.

The workbench footer totals 报销金额, 税额 and 不含税金额 over all filtered detail rows, across pages, with refunds subtracted. Each column counts missing values independently. Known amounts are shown as 已知合计 with the number of missing rows. If every value is missing, the total is shown as — rather than zero.

Hover over or activate a missing count to see the affected source numbers for
that column. The count represents rows. Copying the list places each distinct
source number on a separate line, preserving leading zeros.

Blank date, location and purpose cells stay empty. For legacy online order snapshots whose
reference deductible/non-deductible fields are absent or incorrectly stored as `0/0`, the
split is reconstructed only for business lines confirmed against the supplied settlement
bill: ride/dining are zero-tax, hotel/express/value-added service use tax-inclusive 6%, and
train uses tax-inclusive 9% with a separately calculated 6% refund fee. Other unverified
business lines remain blocked when their bill split is missing.

Transport subcategories `CI00801`, `CI00802`, `CI00804` and `CI00805` map to Kingdee `CI008`. Missing `Xnnn` employee mappings fail before Save.
