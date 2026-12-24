# DTIT Repair AI — Central LAN ব্যবহার নির্দেশিকা

## ১. Server PC প্রস্তুত করুন

1. Windows Server/Main PC-তে **DTIT Central Server Setup** ইনস্টল করুন।
2. Start Menu থেকে **Initialize DTIT License Server** চালান। এটি graphical wizard; প্রয়োজন হলে Windows UAC approval চাইবে। সফল হলে License Server নিজে থেকেই চালু হবে।
3. Start Menu থেকে **Start DTIT License Server** এবং **Start DTIT Central Server** চালান।
4. **Export Central Server Certificate** এবং **Export License Server Certificate** দিয়ে public `.crt` ফাইল দুটি আলাদা করে export করুন।
5. Server Manager চালু করতে Start Menu থেকে **Open Central Server Manager** নির্বাচন করুন।

## ২. Client PC certificate trust

1. Server PC থেকে শুধু `central-server.crt` এবং `license-server.crt` কপি করুন।
2. Server PC-তে export window-তে দেখানো SHA-256 fingerprint নিরাপদ আলাদা মাধ্যমে Client PC-তে মিলিয়ে নিন।
3. Client PC-তে DTIT AI REPAIR Client Setup ইনস্টল করুন।
4. Start Menu থেকে **Trust DTIT Central Server Certificate** চালিয়ে `central-server.crt` নির্বাচন করুন।
5. Start Menu থেকে **Trust DTIT License Server Certificate** চালিয়ে `license-server.crt` নির্বাচন করুন।
6. Fingerprint হুবহু না মিললে Trust নির্বাচন করবেন না।

**কখনোই** `central-server.key`, `license-server-tls.key` বা `signing-private.key` Client PC-তে কপি করবেন না।

## ৩. প্রথম Super Admin account তৈরি

1. Server PC-তে **Open Central Server Manager** চালান।
2. প্রথমবারের setup হলে launcher one-time bootstrap token দেখাবে; **Copy setup token** চাপুন।
3. Setup page-এ token paste করুন।
4. একটি Super Admin username এবং কমপক্ষে ১২ অক্ষরের password দিন।
5. **Create Super Admin account** চাপুন।
6. Super Admin account দিয়ে sign in করুন।

প্রথম setup-এ চারটি বা পাঁচটি account বাধ্যতামূলক নয়। Regular user পরে Administration panel থেকে তৈরি হবে।

## ৪. Multiuser ও permission পরিচালনা

Super Admin login করার পর **Administration** খুলুন।

- **Accounts:** user তৈরি, enable/disable, password reset।
- **Custom roles & permissions:** role তৈরি, বিদ্যমান custom role-এর permission পরিবর্তন, user-কে role assign।
- **Vault file & folder permissions:** user বা role অনুযায়ী read, upload, download, modify, delete ও manage access নির্ধারণ।
- **Activity audit:** username, action, source IP এবং result অনুযায়ী activity দেখা ও filter করা।
- **Vault folder management:** server Vault-এর folder তৈরি, move ও delete।

Permission server-side যাচাই হয়। শুধু UI-তে button লুকিয়ে access control করা হয় না।

## ৫. Client connection address

এই server-এর Windows computer name `MAX` হলে:

- Central Server: `https://MAX:8787`
- License Server: `https://MAX:8788`

License Server connection test `/health` endpoint ব্যবহার করে। Central Server health endpoint হলো `/api/health`। Browser-এ root `/` path-এ 404 দেখা মানেই service বন্ধ নয়।

যদি পুরোনো certificate-এ LAN IP SAN না থাকে, IP address-এর পরিবর্তে certificate-এর DNS hostname ব্যবহার করুন। নতুন certificate তৈরি হলে তার SAN তালিকায় IP থাকলেই IP দিয়ে connect করবেন।

## ৬. Backup ও Restore

Server PC Start Menu থেকে:

- **Backup Central Server:** destination নির্বাচন করে backup তৈরি করে; archive round-trip hash verification করে এবং server restart health-check করে।
- **Restore Central Server:** backup ZIP নির্বাচন করে confirmation দেয়; manifest/hash যাচাই করে, আগের data folder রেখে restore করে এবং নতুন server health-check করে। নতুন data start না হলে আগের data rollback করার চেষ্টা করে।

Backup অন্য নিরাপদ disk/location-এ রাখুন। Restore-এর আগে সঠিক backup নির্বাচন নিশ্চিত করুন।

## ৭. License ও key নিরাপত্তা

- Professional Offline License থাকলে online activation করার জন্য সেটি পরিবর্তন করবেন না।
- `dtit-licenses.db`, `signing-private.key`, `signing-public.der.b64`, `license-server-tls.key` এবং Central Vault data অযথা মুছবেন না।
- TLS private key ও signing private key শুধু Server PC-তেই থাকবে।
- Server-কে public internet-এ expose বা router port-forward করবেন না।

## ৮. Release verification note

CI build ও installer compile সফল হওয়া Windows 10/11 runtime commissioning-এর বিকল্প নয়। Production ব্যবহারের আগে server/client connection, certificate trust, backup/restore rollback, account permissions, session revocation এবং existing license data preservation বাস্তব Windows PC-তে পরীক্ষা করতে হবে।
