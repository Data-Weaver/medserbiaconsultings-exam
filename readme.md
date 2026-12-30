# MEDSERBIA CONSULTINGS – Πλατφόρμα Τεστ και Μελέτης

Node/Express + SQLite. Δεν τρέχει σε Netlify (χρειάζεται backend). Η πλατφόρμα στήνεται χωριστά (π.χ. Render) στο `exam.medserbiaconsultings.gr`.

## Εκκίνηση (τοπικά)
```bash
cd exam-platform
npm install
ADMIN_PASS=... npm start        # http://localhost:3000
```
- **Τεστ:** `/` (αγγλικά: `/en`) · **Μελέτη:** `/study.html` (αγγλικά: `?lang=en`) · **Διαγνωστικό (δωρεάν, χωρίς σύνδεση):** `/diagnostic.html` · **Admin:** `/admin.html`
- Η βάση ερωτήσεων φορτώνεται αυτόματα σε κάθε εκκίνηση (`bank-sync.js`).

## Πρόσβαση: σύνδεση με λογαριασμό (δεν υπάρχουν κωδικοί)
Όποιος έχει λογαριασμό μπορεί να μπει. Τρόποι σύνδεσης:

| Τρόπος | Ενεργοποιείται όταν υπάρχουν αυτές οι μεταβλητές |
|---|---|
| Google (Gmail) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Microsoft (Outlook, Hotmail, Live) | `MS_CLIENT_ID`, `MS_CLIENT_SECRET` |
| Apple | `APPLE_CLIENT_ID` (Services ID), `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (το περιεχόμενο του .p8, με `\n` στις αλλαγές γραμμής) |
| Σύνδεσμος στο email (για Yahoo, εταιρικά κ.λπ.) | `SMTP_USER` + `SMTP_PASS` (Gmail app password, θύρα 465) ή, για οποιαδήποτε υπηρεσία: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` |

Ό,τι δεν έχει ρυθμιστεί δεν εμφανίζεται στην οθόνη σύνδεσης. Χωρίς καμία ρύθμιση δεν μπορεί να συνδεθεί κανείς.

Υποχρεωτικές για παραγωγή: `BASE_URL` (π.χ. `https://exam.medserbiaconsultings.gr`), `ADMIN_USER`, `ADMIN_PASS`.

### Redirect URI (σε όλους τους παρόχους)
`BASE_URL/auth/<πάροχος>/callback`, δηλαδή:
- `https://exam.medserbiaconsultings.gr/auth/google/callback`
- `https://exam.medserbiaconsultings.gr/auth/microsoft/callback`
- `https://exam.medserbiaconsultings.gr/auth/apple/callback`

### Πώς φτιάχνονται τα credentials
**Google:** Google Cloud Console → νέο project → APIs & Services → OAuth consent screen (External, όνομα εφαρμογής, email υποστήριξης, `exam.medserbiaconsultings.gr` ως authorized domain, publish) → Credentials → Create credentials → OAuth client ID → Web application → Authorized redirect URI όπως πάνω. Αντιγράφεις Client ID και Client secret.

**Microsoft:** Microsoft Entra admin center (portal.azure.com) → App registrations → New registration → Supported account types: *"Accounts in any organizational directory and personal Microsoft accounts"* → Redirect URI (Web) όπως πάνω. Μετά Certificates & secrets → New client secret (αντιγράφεις το *Value*). `MS_CLIENT_ID` = Application (client) ID. Γίνονται δεκτοί μόνο προσωπικοί λογαριασμοί Microsoft (Outlook/Hotmail/Live), γιατί οι λογαριασμοί εργασίας/σχολής μπορούν να δηλώσουν οποιοδήποτε email χωρίς επαλήθευση. Με `MS_ALLOW_WORK=1` γίνονται δεκτοί και αυτοί.

**Apple:** Χρειάζεται πληρωμένο λογαριασμό Apple Developer (99 $/έτος). Certificates, Identifiers & Profiles → Identifiers → App ID (με Sign in with Apple) → Services ID (αυτό είναι το `APPLE_CLIENT_ID`) → Configure: domain `exam.medserbiaconsultings.gr` και return URL όπως πάνω. Keys → νέο key με Sign in with Apple → κατεβάζεις το `.p8` (`APPLE_PRIVATE_KEY`), το Key ID (`APPLE_KEY_ID`), και το Team ID (πάνω δεξιά, `APPLE_TEAM_ID`).

### Αποστολή email στο Render
- Το **δωρεάν** πλάνο του Render μπλοκάρει την έξοδο SMTP στις θύρες 25, 465 και 587 (και δεν έχει IPv6), οπότε το Gmail δεν δουλεύει εκεί. Σε πληρωμένο πλάνο δουλεύει κανονικά.
- Λύση για το δωρεάν πλάνο: υπηρεσία που δέχεται θύρα 2525, π.χ. SMTP2GO: `SMTP_HOST=mail.smtp2go.com`, `SMTP_PORT=2525`, `SMTP_USER` και `SMTP_PASS` του SMTP user, `MAIL_FROM="MEDSERBIA CONSULTINGS <noreply@medserbiaconsultings.gr>"` (διεύθυνση που έχει επαληθευτεί στην υπηρεσία).
- `ADMIN_EMAIL`: πού έρχονται οι ειδοποιήσεις νέου τεστ και νέου διαγνωστικού.
- Ο κώδικας είναι στο `mailer.js` και χρησιμοποιείται από όλα τα emails.

### Άλλες ρυθμίσεις
- `SESSION_DAYS` (προεπιλογή 14): διάρκεια σύνδεσης.
- `EXAM_MAX_PER_DAY` (1): τεστ ανά λογαριασμό ανά 24 ώρες. `EXAM_MAX_PER_IP_DAY` (4): τεστ ανά διεύθυνση IP ανά 24 ώρες. `STUDY_DAILY_LIMIT` (100): απαντήσεις μελέτης ανά λογαριασμό ανά ημέρα.
- Admin → «Χρήστες»: λίστα λογαριασμών και αποκλεισμός/επανενεργοποίηση.

## Προστασία των ερωτήσεων
- Καμία απάντηση δεν στέλνεται εκ των προτέρων. Η σωστή απάντηση μιας ερώτησης δίνεται μόνο αφού ο χρήστης απαντήσει σε αυτή. Η απάντηση κλειδώνει στον server και το σκορ υπολογίζεται εκεί.
- Η μελέτη φορτώνει 10 ερωτήσεις ανά αίτημα και έχει ημερήσιο όριο απαντήσεων ανά λογαριασμό. Το «ξανά από την αρχή» δεν μηδενίζει το όριο.
- Όλα απαιτούν σύνδεση. Δεν υπάρχει CORS, οι απαντήσεις του `/api` δεν αποθηκεύονται σε cache, και από τον φάκελο εξυπηρετείται μόνο το `public/` (όχι η βάση ή το `data/`).
- Στις σελίδες φαίνεται αχνά το email του χρήστη ως υδατογράφημα, ώστε ένα διαρρεύσαν στιγμιότυπο να αναγνωρίζεται.
- Όριο: ό,τι βλέπει ένας χρήστης μπορεί να το αντιγράψει με το χέρι. Τα όρια και το υδατογράφημα αυξάνουν το κόστος της μαζικής αντιγραφής και κάνουν τις διαρροές ιχνηλάσιμες, δεν την αποκλείουν εντελώς.

## Βάση δεδομένων και deploy
- Η βάση είναι το αρχείο SQLite `exam.db` (αλλαγή θέσης με `DB_PATH`). Εκεί μένουν λογαριασμοί, συνδέσεις, αποτελέσματα και πρόοδος μελέτης.
- **Στο Render βάλε Persistent Disk** (π.χ. mount στο `/var/data`) και `DB_PATH=/var/data/exam.db`. Χωρίς δίσκο η βάση χάνεται σε κάθε νέο deploy: χάνονται οι λογαριασμοί, τα αποτελέσματα και οι συνδέσεις.
- Απαιτείται Node 18 ή νεότερο. Build: `npm install`, Start: `npm start`.
- Ο κωδικός admin `admin123` απορρίπτεται. Όρισε `ADMIN_USER` και `ADMIN_PASS` πριν ανοίξεις online.

## Τράπεζα 1.000 ερωτήσεων
- Το `data/bank-1000.json` (500 Βιολογίας + 500 Χημείας) είναι το μοναδικό pool για το τεστ και τη μελέτη.
- Σε κάθε εκκίνηση το `bank-sync.js` προσθέτει ό,τι λείπει και αφαιρεί τις παλιές ερωτήσεις: διαγράφονται αν δεν έχουν ιστορικό, αλλιώς μένουν ανενεργές (`active = 0`) ώστε να ανοίγουν σωστά τα παλιά αποτελέσματα. `BANK_PRUNE=off` το απενεργοποιεί.
- Για να αλλάξεις ερωτήσεις, επεξεργάσου το `data/bank-1000.json`. Κάθε ερώτηση έχει `category` (`biology` ή `chemistry`), `question_text`, `option_a` έως `option_d`, και `correct_answer` (`A` έως `D`).

## Δωρεάν Διαγνωστικό Τεστ (15 ερωτήσεις)
- Σελίδα: `/diagnostic.html` (αγγλικά: `/diagnostic.html?lang=en`). Δεν χρειάζεται σύνδεση· ο υποψήφιος αφήνει όνομα, email, τηλέφωνο (προαιρετικό) και συναίνεση.
- Ερωτήσεις: `data/diagnostic-15.json` (8 Βιολογίας + 7 Χημείας), ξεχωριστές από το pool. Οι επιλογές αναμιγνύονται ανά συνεδρία και η βαθμολόγηση γίνεται στον server.
- Βαθμολογία: κάτω από 9/15 → μήνυμα στοχευμένης προετοιμασίας (πακέτο Complete Success)· 9/15 και άνω → συγχαρητήρια και εξάσκηση στις 550+ ερωτήσεις του Complete Success. Τα μηνύματα βρίσκονται στο `diagnostic.js`.
- Leads (admin, Basic auth): `GET /api/admin/diagnostic-sessions` και `GET /api/admin/diagnostic-export.csv`. Αν οριστούν `SMTP_USER`/`SMTP_PASS` στέλνεται email στο admin μόλις ολοκληρωθεί κάθε τεστ.
- `SITE_URL` (προεπιλογή https://medserbiaconsultings.gr): για τον σύνδεσμο επικοινωνίας στο αποτέλεσμα.
