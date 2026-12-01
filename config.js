/* ============================================================================
   PORTAL SETTINGS — the only file you need to edit.
   Nothing here is secret: the Firebase web config is meant to be public.
   Security comes from Apps Script checking every request, not from hiding this.
   (Written as self.PORTAL_CONFIG so the service worker can read it too.)
   ========================================================================== */
self.PORTAL_CONFIG = {

  // Firebase console → Project settings (gear) → General → Your apps → Web app → SDK setup (Config)
  firebase: {
    apiKey: "AIzaSyDxbUDMQUNP9Nn9a9u8JUAKstCHfad27ns",
    authDomain: "portal-kk-meru.firebaseapp.com",
    projectId: "portal-kk-meru",
    storageBucket: "portal-kk-meru.firebasestorage.app",
    messagingSenderId: "736035099824",
    appId: "1:736035099824:web:a49ddcafb7d556321f1775"
  },

  // Push notifications: Firebase console → Project settings → Cloud Messaging →
  // Web configuration → Web Push certificates → Generate key pair → copy the key
  vapidKey: "BD3brMt6Sjjal05TeCvyIe9UschkK18dOhghdHPxb2fS-_WqLx_Knj86GK1QDuxDUQN72uP2h-EZAhG-FWpNLrQ",

  // Apps Script → Deploy → Manage deployments → Web app URL (ends with /exec)
  apiUrl: "https://script.google.com/macros/s/AKfycbwk8Sv8H105LBtTg-Rnyiro8e4t-IKJpphsYg0dxxI_e7HbzXgzy5mFnWaVy1cDxEYZ5A/exec",

  // Choices offered on the registration form (staff can also type "Other").
  // Edit freely — changing these lists does not change anyone's saved details.
  positions: [
    "Pakar Perubatan Keluarga", "Pegawai Perubatan", "Pegawai Pergigian", "Pegawai Farmasi",
    "Penolong Pegawai Perubatan", "Ketua Jururawat / Sister", "Jururawat", "Jururawat Masyarakat",
    "Juruteknologi Makmal Perubatan", "Juru X-Ray", "Juruterapi Pergigian", "Pembantu Pembedahan Pergigian",
    "Pegawai Pemulihan Perubatan", "Pegawai Dietetik", "Penolong Pegawai Kesihatan Persekitaran",
    "Pegawai Tadbir", "Pembantu Tadbir", "Pembantu Perawatan Kesihatan", "Pemandu"
  ],
  units: [
    "Outpatient (OPD)", "Emergency & Treatment Room", "Nursing", "Maternal & Child Health",
    "Pharmacy", "Laboratory", "Radiology", "Dental", "Rehabilitation", "Public Health", "Administration"
  ],

  // Dashboard quick links. Leave url empty ("") to show the tile greyed out.
  quickLinks: [
    { icon: "🗂", label: "TeleME / MyHDW",     url: "" },
    { icon: "🧾", label: "e-Cuti",             url: "" },
    { icon: "💉", label: "MySejahtera Admin",  url: "" },
    { icon: "📦", label: "Stock Request",      url: "" },
    { icon: "🧪", label: "Lab Results",        url: "" },
    { icon: "🛠", label: "Aduan Fasiliti",     url: "" }
  ]
};
