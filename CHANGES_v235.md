# Alpha Flow v235

1. Saved shop price approved automatically (sql/78_auto_approve_saved_shop_price.sql)
   - A line sent for approval at exactly the shop's saved (locked) price for that
     product is approved by the database ("Auto: saved shop price"), whatever app
     version the rep's phone runs.
   - Such an order is not hidden from Billing when nothing else is waiting for Admin.
   - Any other price still goes to Admin (lock rule from v234 unchanged).
2. App update prompt
   - Phones check for a new version when the app returns to the foreground (max every
     5 min) and every 30 min; the "Update available" banner now also shows when the
     update was found before the screen loaded.
3. Build label v235.

Deploy: app (dist/) and sql/78 in any order. Requires 74 and 77 already applied.
