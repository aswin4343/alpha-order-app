# Alpha Flow v236 (includes v235)

Problem (28/12): approved prices (ISTHANBUL → Shoestring ₹320, WATERMELON →
Crazy Noodles ₹100, …) still showed "Admin Approval Required", while others
(YUM AND THRIVE → Shoestring ₹270) showed "🔒 Approved".

Cause: shops from the original customer list carry a device id, not the
database id. The order screen looked up saved approvals only by database id,
so for those shops it found none. Shops added later (cloud_ ids) worked.
The database itself had the approvals (verified for ISTHANBUL).

Fix (app only, no SQL):
- loadShopPriceApprovals resolves the database id the same way saving an order
  does: shop name + route, then shop name alone if only one shop has that name.
- OrderPage reloads approvals and Last Prices when the app comes back to the
  screen (max every 30 s) and every 2 minutes while a shop is open.
- Build label v236.

Still needed from v235: run sql/78_auto_approve_saved_shop_price.sql.
