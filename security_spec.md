# LedgerGrid Security Specification (Phase 0)

## 1. Data Invariants
1. **User Isolation**: `/users/{userId}` and `/users/{userId}/memberships/{companyId}` are strictly accessible only when `request.auth.uid == userId` and email is verified.
2. **Company Ownership & Membership**: All company subcollections (`items`, `parties`, `vouchers`, `voucherLines`, `gstFilings`, `terminals`) require `isCompanyMember(companyId)`. Only the `ownerId` can mutate company GSTIN/opening balances, manage `joinCodes`, or remove `members`.
3. **Anti-Privilege-Escalation on Join**: Users creating `/companies/{companyId}/members/{uid}` via a `joinCode` cannot self-assign `'owner'` role; their role must equal `get(.../joinCodes/$(joinCode)).data.role` (`'accountant'` or `'operator'`) and the code must be `active == true`.
4. **Temporal & Identity Integrity**: `createdAt == request.time` on create; `createdAt == existing().createdAt` and `updatedAt == request.time` on update; `createdBy == request.auth.uid` on create and immutable on update.
5. **Path & Size Bounds**: Every document ID satisfies `^[a-zA-Z0-9_\-]+$` and length `<= 128`. Every string field has strict `.size()` upper bounds.

## 2. Dirty Dozen Adversarial Payloads
1. Unauthenticated read on `/companies/comp_1/vouchers/v_1` -> `PERMISSION_DENIED`
2. Unverified email (`email_verified: false`) attempting write on `/companies/comp_1/items/item_1` -> `PERMISSION_DENIED`
3. Shadow field injection (`isAdmin: true`) on `/companies/comp_1` create -> `PERMISSION_DENIED`
4. Spoofed `ownerId` (`ownerId: "victim_uid"`) on `/companies/comp_1` create -> `PERMISSION_DENIED`
5. Self-escalation to `role: "owner"` when creating `/companies/comp_1/members/{attackerUid}` with an operator `joinCode` -> `PERMISSION_DENIED`
6. Non-member querying `list` on `/companies` without `ownerId == request.auth.uid` -> `PERMISSION_DENIED`
7. Client-forged timestamp (`createdAt: "2020-01-01T00:00:00Z"`) on `/companies/comp_1/vouchers/v_1` -> `PERMISSION_DENIED`
8. Path ID poisoning (`itemId: "../../../admin"` or 500-char ID) -> `PERMISSION_DENIED`
9. Mutating `createdBy` or `createdAt` during an `update` on `/companies/comp_1/items/item_1` -> `PERMISSION_DENIED`
10. Invalid `gstRate` or negative `totalAmount` on `/companies/comp_1/vouchers/v_1` -> `PERMISSION_DENIED`
11. Modifying a `void` voucher (terminal state lock) by non-owner -> `PERMISSION_DENIED`
12. Non-member reading `/companies/comp_1/parties/p_1` (PII leak: phone/email/address) -> `PERMISSION_DENIED`
