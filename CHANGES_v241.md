# Alpha Flow v241 (includes v235–v240)

Fix: approved shop prices (and price tags) missing on some devices.

Cause (01/01/2027, KS PROVISION → TOMATO SAUCE 1KG FRUITOMANS ₹66.5): the
device was showing the app's bundled starter product list (no prices, no
price-list id). The app only downloads the catalogue when the cloud version is
newer than the version it last saved; after the device's product cache had been
reset to the starter list, the saved version still said "up to date", so the
real catalogue was never downloaded again. Without a price list the approval
could not be matched, and the card showed no MRP/RP/WP.

Fix (src/context/AppContext.jsx only):
- If the local product list has no price-list ids (starter list / very old
  cache), download the cloud catalogue regardless of the saved version.
- When the starter list is loaded, the saved catalogue version is cleared.
No database change.
