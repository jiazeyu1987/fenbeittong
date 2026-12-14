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
| request/refund total | 费用归属部门金额 | blank |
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

Online settlement details are kept as signed rows. Refunds remain negative and
value-added service charges remain independent rows; neither may be merged into
the original travel or dining line in the source data. Because Kingdee rejects a
negative expense amount, an ERP payload combines a refund with the original ticket
identified by Fenbeitong `root_ticket_id`; the resulting positive row is the net
refund fee. `business line + source detail id` identifies the source row, while
every row must satisfy `enterprise payment = tax + excluding tax`.
The ERP payload never substitutes missing dates, locations, purpose, tax, or
excluding-tax values. Source-provided blank cells stay blank.

`FDate` takes the offline final approval time (including `complete_time`) or online enterprise bill date. Before a real preview/save, `QueryBusinessInfo` resolves the unique writable date field named 提交日期 in the selected account. Both `FBillHead` and `FEntity` are supported; the field key is used on Save and its property name on View. Missing, ambiguous or locked fields stop the operation before Save. The local test account's `FEntity[].F_ora_Date_83g` is not assumed to exist in production. Metadata is cached for ten minutes per service, account, user and organization, and failed queries are not cached.

Save verification compares the application date and every submission date with the source. A dropped/different value reports its field path, sent value and read-back value. A successful Save followed by a mismatch or failed View keeps the original FID/number and is shown as 已保存ERP·待核对, separately from unsaved failures. This also covers organization/applicant, source-type and payment-option verification errors after Save. Retry updates the original FID; a matching header alone never clears pending date verification. Source orders grouped into one bill share a queue per target service/account/organization/bill for prepare and save. A failed operation releases its queue so another queued source order can proceed.

The offline CLI `node scripts/diagnose-source-dates.js --state <state.json> --bill <sourceBillNumber>` diagnoses the legacy date fields used by release `3a173f9` without contacting Kingdee or modifying the file.

The workbench shows these dates as 终审日期 and 提交日期. `FProposerID`, `FRequestDeptID`, `FOrgID`, `FExpenseOrgId`, totals and `FEntity` fields receive the mapped values. Employee lookup must find the exact employee in the target organization before saving; a missing lookup never falls back to a raw source employee code. Kingdee's `FDocumentStatus` remains `Z` (draft) in the Save request. Local runs write the business line to `FEntity[].F_ora_Text_83g`. Production runs (`NODE_ENV=production`) write to `FEntity[].F_WSGV_Text_qtr`; this explicit production mapping is unchanged. Save verification reads the same field that was written. Missing source business-line values remain blank.

Blank date, location and purpose cells stay empty. For legacy online order snapshots whose
reference deductible/non-deductible fields are absent or incorrectly stored as `0/0`, the
split is reconstructed only for business lines confirmed against the supplied settlement
bill: ride/dining are zero-tax, hotel/express/value-added service use tax-inclusive 6%, and
train uses tax-inclusive 9% with a separately calculated 6% refund fee. Other unverified
business lines remain blocked when their bill split is missing.

Transport subcategories `CI00801`, `CI00802`, `CI00804` and `CI00805` map to Kingdee `CI008`. Missing `Xnnn` employee mappings fail before Save.
