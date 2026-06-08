Problem:

User clicks Pay 10 times.

AI Prompt:

Implement Idempotency Key.

Header:

Idempotency-Key

Store request result.

If same key received:

Return existing response.

Prevent duplicate payments.

Practice:

Send same request 10 times.

Verify:

Only one payment created.