/**
 * Real-world style names across scripts and languages. Screening must never reject any of these, nor flag them
 * for review (SPEC §5.1 CI corpus). Includes names that collide with profanity under naive substring filters.
 */
export const REAL_NAMES: string[] = [
  // Names and places that collide with English profanity
  "Dick Van Dyke", "Richard Dickinson", "Alexander Cockburn", "John Hancock", "Lars Lund", "Chan Fuk Wing",
  "Anthony Weiner", "Robert Butts", "Kofi Assante", "Kamal Dikshit", "Jean Hoar", "Alan Cumming", "Fanny Ardant",
  "Gay Talese", "Juan Morón", "Sarah Penistone", "Hans Kuntz", "Alfred Hitchcock", "Julian Assange", "Anne Sexton",
  "Benedict Cumberbatch", "Rahmon Shittu", "Analía Sánchez", "Jean Arsenault", "Hiroshi Fukushima", "Kenji Fukuoka",
  "Yuki Fukui", "Astrid Fagerlund", "Pornthip Rojanasunand", "Jan van Dyke", "Joe Cocker", "Gregory Peacock",
  "Peter Dickens", "Titus Welliver", "Nguyễn Văn Phúc", "Phạm Thị Bích", "Shital Patel",
  // Latin script, European
  "Seán Ó Briain", "Siobhán Ní Dhomhnaill", "Niamh O'Sullivan", "Llywelyn ap Gruffydd", "Rhiannon Llŷr",
  "Gwenllian ferch Rhys", "Dafydd ap Gwilym", "Björk Guðmundsdóttir", "Þórður Sigurðsson", "Sigurður Ægir Þorsteinsson",
  "Şebnem Çelik", "İbrahim Öztürk", "Gökçe Yıldız", "Szabó László", "Kovács Éva", "Ödön Tőkés", "Łukasz Wójcik",
  "Małgorzata Szczepańska", "Zbigniew Brzeziński", "Antonín Dvořák", "Jiří Přibyl", "María José García-López",
  "João Conceição", "Jürgen Weiß", "François Lefèvre", "Søren Kierkegaard", "Øystein Bråten", "Åsa Lindqvist",
  "Jan van der Berg", "Ruud van Nistelrooy",
  // Hawaiian, Yoruba, Igbo, others
  "Kalākaua Kaʻōpua", "Leilani Kamakawiwoʻole", "Olúwáṣeun Adébáyọ̀", "Chinedu Okonkwo", "Chimamanda Ngozi Adichie",
  "Ngũgĩ wa Thiong'o", "Wangari Maathai", "Aroha Te Rangi",
  // Hyphenated, apostrophes, mononyms
  "Jean-Luc Picard", "Anne-Marie Slaughter", "Hans-Georg Gadamer", "Shaquille O'Neal", "Ta'Nehisi Coates",
  "D'Angelo Russell", "Ma'ruf Amin", "N'Golo Kanté", "Sukarno", "Madonna", "Zendaya", "Beyoncé", "Pelé", "Björk",
  "Suharto", "Nusrat",
  // CJK
  "山田 太郎", "山田太郎", "佐藤 花子", "鈴木一郎", "さくら", "ジョン・スミス", "王伟", "李 娜", "张三丰", "欧阳修",
  "陈福", "刘慈欣", "김민준", "이서연", "박 지민",
  // Arabic and Hebrew
  "محمد بن سلمان", "فاطمة الزهراء", "عبد الله بن عبد العزيز", "ليلى أحمد", "דוד בן גוריון", "שרה כהן", "יוסי לוי",
  // Cyrillic and Greek
  "Дмитрий Иванов", "Анна Каренина", "Борис Ельцин", "Олександр Петренко", "Йован Йовановић", "Мария Склодовская",
  "Бат-Эрдэнэ Цэрэн", "Αλέξανδρος Παπαδόπουλος", "Σοφία Νικολάου",
  // Indic, Southeast Asian, Caucasus, East African
  "अमित शर्मा", "प्रिया कुमारी", "सत्यजित राय", "கமல்ஹாசன்", "রবীন্দ্রনাথ ঠাকুর", "శ్రీనివాస్ రెడ్డి", "สมชาย ใจดี",
  "กิตติ พงษ์พานิช", "Nguyễn Thị Minh Khai", "Trần Đại Quang", "Đặng Thùy Trâm", "Lê Phúc Hậu", "សុខ ចាន់",
  "အောင်ဆန်းစုကြည်", "කුමාර සංගක්කාර", "გიორგი ბერიძე", "Արամ Խաչատրյան", "አበበ ቢቂላ",
];
