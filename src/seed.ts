import "dotenv/config";
import { ObjectId, type Db } from "mongodb";
import { createAuth, getAuthBaseURL } from "./auth.js";
import { connectDB, getDB } from "./config/db.js";
import type { StoredAuthUser, UserRole } from "./types/auth.js";
import type { CateringCategory, CateringPackage, PackageMenuItem } from "./types/catalog.js";
import type { BookingRecord, BookingStatus, BookingStatusChange } from "./types/booking.js";
import type { PaymentTransaction } from "./types/payment.js";

const DAY = 24 * 60 * 60 * 1000;
const seedPassword = process.env.SEED_PASSWORD || "CaterPro@12345";

const image = (id: string, width = 1200) =>
  `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${width}&q=80`;

const categorySeeds: Array<Omit<CateringCategory, "_id" | "createdAt" | "updatedAt" | "isActive">> = [
  {
    name: "Wedding Catering",
    slug: "wedding-catering",
    description: "Celebration menus for your big day, from welcome bites to dessert.",
    image: image("photo-1519741497674-611481863552"),
  },
  {
    name: "Corporate Events",
    slug: "corporate-events",
    description: "Polished catering for meetings, launches, and team celebrations.",
    image: image("photo-1517248135467-4c7edcad34c4"),
  },
  {
    name: "Birthday Parties",
    slug: "birthday-parties",
    description: "Fun, crowd-pleasing spreads for milestones big and small.",
    image: image("photo-1530103862676-de8c9debad1d"),
  },
  {
    name: "Outdoor Events",
    slug: "outdoor-events",
    description: "Fresh, easy-to-serve menus built for picnics and open-air gatherings.",
    image: image("photo-1504674900247-0877df9cc836"),
  },
  {
    name: "Family Gatherings",
    slug: "family-gatherings",
    description: "Comforting shared dishes for reunions and time with loved ones.",
    image: image("photo-1547592180-85f173990554"),
  },
];

type ManagerSeed = {
  email: string;
  name: string;
  businessName: string;
  businessDescription: string;
  businessPhone: string;
  businessAddress: string;
  businessImage: string;
};

const managerSeeds: ManagerSeed[] = [
  {
    email: "manager@caterpro.com",
    name: "Rina Chowdhury",
    businessName: "Rina's Table Catering",
    businessDescription: "Seasonal Bangladeshi and continental menus cooked fresh for weddings, corporate lunches, and family celebrations across Dhaka.",
    businessPhone: "+880 1711-100001",
    businessAddress: "House 12, Road 7, Dhanmondi, Dhaka",
    businessImage: image("photo-1556910103-1c02745aae4d", 600),
  },
  {
    email: "manager2@caterpro.com",
    name: "Imran Kabir",
    businessName: "Dhaka Feast Caterers",
    businessDescription: "Live stations, grilled favourites, and crowd-pleasing desserts for outdoor events and corporate gatherings.",
    businessPhone: "+880 1711-100002",
    businessAddress: "Plot 4, Gulshan Avenue, Dhaka",
    businessImage: image("photo-1555244162-803834f70033", 600),
  },
];

type PackageSeed = {
  name: string;
  categorySlug: string;
  managerEmail: string;
  description: string;
  images: string[];
  pricePerPerson: number;
  minimumGuests: number;
  additionalInfo: string;
  menuItems: PackageMenuItem[];
};

const menuImages = {
  appetizer: image("photo-1546069901-ba9599a7e63c", 600),
  main: image("photo-1504674900247-0877df9cc836", 600),
  dessert: image("photo-1551024506-0bccd828d307", 600),
  beverage: image("photo-1514432324607-a09d9b4aefdd", 600),
};

const packageSeeds: PackageSeed[] = [
  {
    name: "Wedding Gold Feast",
    categorySlug: "wedding-catering",
    managerEmail: "manager@caterpro.com",
    description: "A complete wedding-day spread with a welcome platter, rich main courses, and a dessert bar. Designed for large celebrations and served by a dedicated catering team.",
    images: [image("photo-1519741497674-611481863552"), image("photo-1414235077428-338989a2e8c0")],
    pricePerPerson: 1250,
    minimumGuests: 100,
    additionalInfo: "Includes serving staff, chafing dishes, and basic table setup. Final menu choices are confirmed with your catering partner after booking.",
    menuItems: [
      { name: "Kashmiri Chicken Kebab", category: "Appetizer", description: "Char-grilled minced chicken skewers with mint chutney.", image: menuImages.appetizer },
      { name: "Mutton Kacchi Biryani", category: "Main Course", description: "Slow-cooked mutton and fragrant basmati rice with borhani on the side.", image: menuImages.main },
      { name: "Zarda Rice & Firni", category: "Dessert", description: "Sweet saffron rice paired with creamy rice pudding.", image: menuImages.dessert },
      { name: "Rose Lassi", category: "Beverage", description: "Chilled yoghurt drink lightly sweetened with rose water.", image: menuImages.beverage },
    ],
  },
  {
    name: "Corporate Executive Lunch",
    categorySlug: "corporate-events",
    managerEmail: "manager@caterpro.com",
    description: "Boxed and buffet-ready executive lunches delivered on time for board meetings, product launches, and team offsites. Clean flavours and easy service.",
    images: [image("photo-1517248135467-4c7edcad34c4"), image("photo-1565299624946-b28f40a0ae38")],
    pricePerPerson: 650,
    minimumGuests: 20,
    additionalInfo: "Available for weekday lunch service. Boxed portions available on request for off-site meetings.",
    menuItems: [
      { name: "Grilled Chicken Wrap", category: "Appetizer", description: "Soft flatbread with grilled chicken, lettuce, and garlic sauce.", image: menuImages.appetizer },
      { name: "Herb Rice & Roast Chicken", category: "Main Course", description: "Roast chicken quarter with herbed rice and seasonal vegetables.", image: menuImages.main },
      { name: "Chocolate Brownie", category: "Dessert", description: "Fudgy brownie square with a walnut topping.", image: menuImages.dessert },
      { name: "Fresh Mint Lemonade", category: "Beverage", description: "Refreshing lemonade with fresh mint leaves.", image: menuImages.beverage },
    ],
  },
  {
    name: "Birthday Bash Platter",
    categorySlug: "birthday-parties",
    managerEmail: "manager2@caterpro.com",
    description: "A playful party menu with crispy bites, sliders, and a colourful dessert table that works for kids and adults alike.",
    images: [image("photo-1530103862676-de8c9debad1d"), image("photo-1551024506-0bccd828d307")],
    pricePerPerson: 720,
    minimumGuests: 15,
    additionalInfo: "Party games are not included. Cake can be arranged by your partner on request.",
    menuItems: [
      { name: "Crispy Chicken Popcorn", category: "Appetizer", description: "Golden bite-sized chicken with peri-peri dip.", image: menuImages.appetizer },
      { name: "Mini Beef Sliders", category: "Main Course", description: "Soft buns with beef patties, cheese, and pickles.", image: menuImages.main },
      { name: "Rainbow Cupcakes", category: "Dessert", description: "Vanilla cupcakes with buttercream swirls.", image: menuImages.dessert },
      { name: "Mango Milkshake", category: "Beverage", description: "Thick seasonal mango shake served chilled.", image: menuImages.beverage },
    ],
  },
  {
    name: "Garden Party Grill",
    categorySlug: "outdoor-events",
    managerEmail: "manager2@caterpro.com",
    description: "An open-air grill menu built around smoky kebabs, fresh salads, and easy-to-share sides for lawn parties and courtyard gatherings.",
    images: [image("photo-1504674900247-0877df9cc836"), image("photo-1555244162-803834f70033")],
    pricePerPerson: 950,
    minimumGuests: 30,
    additionalInfo: "Requires space for a live grill station and access to water. Suitable for outdoor venues with covered backup area.",
    menuItems: [
      { name: "Chicken Tikka Skewers", category: "Appetizer", description: "Yoghurt-marinated chicken cooked over charcoal.", image: menuImages.appetizer },
      { name: "Seekh Kebab & Naan", category: "Main Course", description: "Spiced beef seekh kebab with warm naan and mint raita.", image: menuImages.main },
      { name: "Grilled Pineapple", category: "Dessert", description: "Caramelised pineapple with a dusting of chaat masala.", image: menuImages.dessert },
      { name: "Lemon Mint Cooler", category: "Beverage", description: "Fizzy lemon and mint cooler served over ice.", image: menuImages.beverage },
    ],
  },
  {
    name: "Family Reunion Table",
    categorySlug: "family-gatherings",
    managerEmail: "manager@caterpro.com",
    description: "Comforting shared dishes for a long table of family and friends. Generous portions of rice, curry, and something sweet to finish.",
    images: [image("photo-1547592180-85f173990554"), image("photo-1567620905732-2d1ec7ab7445")],
    pricePerPerson: 580,
    minimumGuests: 25,
    additionalInfo: "Buffet style with disposable or reusable crockery. Vegetarian options can be arranged after booking.",
    menuItems: [
      { name: "Vegetable Shami", category: "Appetizer", description: "Soft lentil and vegetable patties with tamarind sauce.", image: menuImages.appetizer },
      { name: "Chicken Bhuna & Polao", category: "Main Course", description: "Rich chicken curry with fragrant polao rice.", image: menuImages.main },
      { name: "Mishti Doi", category: "Dessert", description: "Traditional sweetened yoghurt set in earthen cups.", image: menuImages.dessert },
      { name: "Borhani", category: "Beverage", description: "Spiced yoghurt drink with mint and mustard.", image: menuImages.beverage },
    ],
  },
  {
    name: "Evening Canapé Reception",
    categorySlug: "corporate-events",
    managerEmail: "manager2@caterpro.com",
    description: "Elegant passed canapés and mocktail stations for evening receptions, product launches, and networking events.",
    images: [image("photo-1414235077428-338989a2e8c0"), image("photo-1546069901-ba9599a7e63c")],
    pricePerPerson: 1100,
    minimumGuests: 40,
    additionalInfo: "Includes uniformed service staff for two hours. Extra service hours can be arranged with your partner.",
    menuItems: [
      { name: "Prawn Cocktail Cups", category: "Appetizer", description: "Chilled prawns with cocktail sauce in crisp lettuce cups.", image: menuImages.appetizer },
      { name: "Chicken Satay Skewers", category: "Main Course", description: "Peanut-glazed chicken skewers with cucumber relish.", image: menuImages.main },
      { name: "Mini Cheesecake Tarts", category: "Dessert", description: "Bite-sized baked cheesecakes with berry compote.", image: menuImages.dessert },
      { name: "Blue Lagoon Mocktail", category: "Beverage", description: "Citrus and blue curaçao-style syrup mocktail with soda.", image: menuImages.beverage },
    ],
  },
  // Budget-friendly packages so tight budgets (e.g. 80 guests on BDT 40,000)
  // still have real options in the catalog and the AI assistant.
  {
    name: "Budget Birthday Bites",
    categorySlug: "birthday-parties",
    managerEmail: "manager2@caterpro.com",
    description: "A cheerful, wallet-friendly birthday spread with crowd-pleasing snacks, a hearty main, and cake-style dessert for kids and adults alike.",
    images: [image("photo-1530103862676-de8c9debad1d"), image("photo-1555244162-803834f70033")],
    pricePerPerson: 450,
    minimumGuests: 40,
    additionalInfo: "Buffet service in disposable eco-friendly boxes and plates. Birthday table setup included; the cake itself is not included.",
    menuItems: [
      { name: "Vegetable Spring Rolls", category: "Appetizer", description: "Crispy rolls stuffed with spiced cabbage and carrot, served with chilli sauce.", image: menuImages.appetizer },
      { name: "Chicken Fried Rice", category: "Main Course", description: "Wok-tossed rice with chicken, egg, and spring onion.", image: menuImages.main },
      { name: "Chilli Chicken", category: "Main Course", description: "Bite-sized chicken in a sweet and mildly spicy sauce.", image: menuImages.main },
      { name: "Chocolate Pastry", category: "Dessert", description: "Soft chocolate sponge slice with chocolate cream.", image: menuImages.dessert },
      { name: "Soft Drink", category: "Beverage", description: "Chilled soft drink can per guest.", image: menuImages.beverage },
    ],
  },
  {
    name: "Everyday Dawat Essentials",
    categorySlug: "family-gatherings",
    managerEmail: "manager@caterpro.com",
    description: "Simple, home-style Bangladeshi dishes for milad mahfils, small family dawats, and community gatherings on a tight budget.",
    images: [image("photo-1585937421612-70a008356fbe"), image("photo-1567620905732-2d1ec7ab7445")],
    pricePerPerson: 320,
    minimumGuests: 50,
    additionalInfo: "Packed meal boxes or self-serve buffet. Drinking water included; serving staff available at extra cost after booking.",
    menuItems: [
      { name: "Plain Polao", category: "Main Course", description: "Fragrant aromatic rice cooked with ghee and whole spices.", image: menuImages.main },
      { name: "Chicken Roast", category: "Main Course", description: "Classic Bangladeshi wedding-style chicken roast in a rich, mildly sweet gravy.", image: menuImages.main },
      { name: "Beef Rezala", category: "Main Course", description: "Tender beef in a light yoghurt and cashew gravy.", image: menuImages.main },
      { name: "Shemai", category: "Dessert", description: "Sweet vermicelli simmered in milk with cardamom.", image: menuImages.dessert },
      { name: "Mineral Water", category: "Beverage", description: "Half-litre bottled water per guest.", image: menuImages.beverage },
    ],
  },
];

function isoDate(offsetDays: number) {
  return new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
}

async function ensureUser(
  auth: ReturnType<typeof createAuth>,
  db: Db,
  email: string,
  name: string,
  role: UserRole,
  extra: Record<string, unknown> = {},
): Promise<StoredAuthUser> {
  const users = db.collection<StoredAuthUser>("user");
  let existing = await users.findOne({ email });
  if (!existing) {
    await auth.api.signUpEmail({
      body: { name, email, password: seedPassword },
      headers: new Headers({ origin: getAuthBaseURL() }),
    });
    existing = await users.findOne({ email });
  }
  if (!existing) throw new Error(`Could not create seeded account ${email}`);
  await users.updateOne(
    { _id: existing._id },
    { $set: { ...extra, name, role, updatedAt: new Date() } },
  );
  const updated = await users.findOne({ _id: existing._id });
  if (!updated) throw new Error(`Could not update seeded account ${email}`);
  return updated;
}

function buildStatusHistory(
  finalStatus: BookingStatus,
  customerId: ObjectId,
  managerId: ObjectId,
  baseTime: number,
): BookingStatusChange[] {
  const chains: Record<string, BookingStatus[]> = {
    pending: ["pending"],
    confirmed: ["pending", "confirmed"],
    preparation: ["pending", "confirmed", "preparation"],
    in_progress: ["pending", "confirmed", "preparation", "in_progress"],
    completed: ["pending", "confirmed", "preparation", "in_progress", "completed"],
    rejected: ["pending", "rejected"],
    cancelled: ["pending", "cancelled"],
  };
  const chain = chains[finalStatus] ?? ["pending"];
  return chain.map((status, index) => ({
    status,
    actorId: index === 0 ? customerId.toHexString() : managerId.toHexString(),
    actorRole: index === 0 ? "customer" : "catering_manager",
    changedAt: new Date(baseTime + index * 60 * 60 * 1000),
  }));
}

async function run() {
  await connectDB();
  const db = getDB();
  const auth = createAuth(db);

  console.log(`Seeding CaterPro database “${db.databaseName}”…`);

  const admin = await ensureUser(auth, db, "admin@caterpro.com", "CaterPro Admin", "admin");
  console.log(`Admin account ready: ${admin.email}`);

  const managers: StoredAuthUser[] = [];
  for (const seed of managerSeeds) {
    const manager = await ensureUser(auth, db, seed.email, seed.name, "catering_manager", {
      businessName: seed.businessName,
      businessDescription: seed.businessDescription,
      businessPhone: seed.businessPhone,
      businessAddress: seed.businessAddress,
      businessImage: seed.businessImage,
    });
    managers.push(manager);
  }
  const managerByEmail = new Map(managers.map((manager) => [manager.email!, manager]));

  const customers: StoredAuthUser[] = [];
  customers.push(await ensureUser(auth, db, "customer@caterpro.com", "Nusrat Ahmed", "customer", {
    phone: "+880 1711-200001",
    address: "Flat 5B, Road 11, Banani, Dhaka",
    image: image("photo-1494790108377-be9c29b29330", 200),
  }));
  customers.push(await ensureUser(auth, db, "customer2@caterpro.com", "Tanvir Hasan", "customer", {
    phone: "+880 1711-200002",
    address: "House 22, Uttara Sector 7, Dhaka",
    image: image("photo-1500648767791-00dcc994a43e", 200),
  }));

  const categories = db.collection<CateringCategory>("categories");
  const categoryBySlug = new Map<string, CateringCategory>();
  const now = new Date();
  for (const seed of categorySeeds) {
    const existing = await categories.findOne({ slug: seed.slug });
    if (existing) {
      await categories.updateOne(
        { _id: existing._id },
        { $set: { name: seed.name, description: seed.description, image: seed.image, isActive: true, updatedAt: now } },
      );
      categoryBySlug.set(seed.slug, { ...existing, ...seed, isActive: true });
    } else {
      const created: CateringCategory = {
        ...seed,
        _id: new ObjectId(),
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      await categories.insertOne(created);
      categoryBySlug.set(seed.slug, created);
    }
  }
  console.log(`Categories ready: ${categoryBySlug.size}`);

  const packagesCollection = db.collection<CateringPackage>("cateringPackages");
  const packageByName = new Map<string, CateringPackage>();
  for (const seed of packageSeeds) {
    const manager = managerByEmail.get(seed.managerEmail);
    const category = categoryBySlug.get(seed.categorySlug);
    if (!manager || !category) throw new Error(`Missing manager or category for ${seed.name}`);
    const managerId = new ObjectId(String(manager._id));
    const existing = await packagesCollection.findOne({ name: seed.name, managerId });
    const packageFields = {
      description: seed.description,
      categoryId: category._id,
      images: seed.images,
      pricePerPerson: seed.pricePerPerson,
      minimumGuests: seed.minimumGuests,
      menuItems: seed.menuItems,
      additionalInfo: seed.additionalInfo,
      isPublished: true,
      updatedAt: now,
    };
    if (existing) {
      await packagesCollection.updateOne({ _id: existing._id }, { $set: packageFields });
      packageByName.set(seed.name, { ...existing, ...packageFields });
    } else {
      const created: CateringPackage = {
        ...packageFields,
        _id: new ObjectId(),
        name: seed.name,
        managerId,
        createdAt: now,
      };
      await packagesCollection.insertOne(created);
      packageByName.set(seed.name, created);
    }
  }
  console.log(`Packages ready: ${packageByName.size}`);

  const bookingsCollection = db.collection<BookingRecord>("bookings");
  const transactionsCollection = db.collection<PaymentTransaction>("transactions");

  const existingDemoBookings = await bookingsCollection.countDocuments({
    customerId: { $in: customers.map((customer) => new ObjectId(String(customer._id))) },
  });
  if (existingDemoBookings > 0) {
    console.log("Demo bookings already exist for seeded customers; skipping booking and transaction seed.");
  } else {
    type BookingSeed = {
      customerIndex: number;
      packageName: string;
      guestCount: number;
      eventOffsetDays: number;
      createdDaysAgo: number;
      status: BookingStatus;
      paid?: boolean;
      review?: { rating: number; comment: string };
      specialRequirements?: string;
      eventLocation: string;
    };
    const bookingSeeds: BookingSeed[] = [
      {
        customerIndex: 0,
        packageName: "Wedding Gold Feast",
        guestCount: 120,
        eventOffsetDays: -15,
        createdDaysAgo: 35,
        status: "completed",
        paid: true,
        review: {
          rating: 5,
          comment: "From the welcome bites to the dessert table, every dish arrived hot, beautifully presented, and exactly as described. Our guests are still talking about it!",
        },
        eventLocation: "Community Centre, Dhanmondi, Dhaka",
      },
      {
        customerIndex: 1,
        packageName: "Corporate Executive Lunch",
        guestCount: 35,
        eventOffsetDays: -9,
        createdDaysAgo: 24,
        status: "completed",
        paid: true,
        review: {
          rating: 5,
          comment: "Our office lunch was flawless. Clear per-guest pricing, quick confirmation, and paying after the event made the whole process stress-free.",
        },
        eventLocation: "Head Office, Gulshan 2, Dhaka",
      },
      {
        customerIndex: 0,
        packageName: "Birthday Bash Platter",
        guestCount: 30,
        eventOffsetDays: -5,
        createdDaysAgo: 18,
        status: "completed",
        paid: true,
        review: {
          rating: 4,
          comment: "The menu had something for every age group, and the team handled the setup so we could simply enjoy the party.",
        },
        eventLocation: "Rooftop Garden, Banani, Dhaka",
      },
      {
        customerIndex: 0,
        packageName: "Family Reunion Table",
        guestCount: 28,
        eventOffsetDays: -4,
        createdDaysAgo: 16,
        status: "completed",
        eventLocation: "Family home, Uttara, Dhaka",
      },
      {
        customerIndex: 1,
        packageName: "Garden Party Grill",
        guestCount: 40,
        eventOffsetDays: 5,
        createdDaysAgo: 3,
        status: "confirmed",
        specialRequirements: "Keep two vegetarian portions separate from the grill.",
        eventLocation: "Lakeside Lawn, Baridhara, Dhaka",
      },
      {
        customerIndex: 0,
        packageName: "Evening Canapé Reception",
        guestCount: 45,
        eventOffsetDays: 2,
        createdDaysAgo: 6,
        status: "preparation",
        eventLocation: "Hotel Ballroom, Kawran Bazar, Dhaka",
      },
      {
        customerIndex: 1,
        packageName: "Corporate Executive Lunch",
        guestCount: 25,
        eventOffsetDays: 20,
        createdDaysAgo: 1,
        status: "pending",
        eventLocation: "Training Centre, Mohakhali, Dhaka",
      },
    ];

    let paidIndex = 0;
    for (const seed of bookingSeeds) {
      const customer = customers[seed.customerIndex];
      const packageItem = packageByName.get(seed.packageName);
      if (!packageItem) throw new Error(`Missing package for booking seed: ${seed.packageName}`);
      const managerAccount = managers.find((manager) => String(manager._id) === packageItem.managerId.toHexString());
      if (!managerAccount) throw new Error(`Missing manager for booking seed: ${seed.packageName}`);
      const managerId = new ObjectId(String(managerAccount._id));
      const customerId = new ObjectId(String(customer._id));
      const category = Array.from(categoryBySlug.values()).find((item) => item._id.equals(packageItem.categoryId));
      const totalAmount = packageItem.pricePerPerson * seed.guestCount;
      const baseTime = Date.now() - seed.createdDaysAgo * DAY;
      const statusHistory = buildStatusHistory(seed.status, customerId, managerId, baseTime);
      const updatedAt = statusHistory[statusHistory.length - 1].changedAt ?? new Date(baseTime);
      const bookingId = new ObjectId();
      const booking: BookingRecord = {
        _id: bookingId,
        customerId,
        customerName: customer.name ?? "",
        customerEmail: customer.email ?? "",
        managerId,
        manager: {
          name: managerAccount.name ?? "",
          businessName: managerAccount.businessName ?? "",
          businessPhone: managerAccount.businessPhone ?? "",
          businessAddress: managerAccount.businessAddress ?? "",
          businessEmail: managerAccount.email ?? "",
        },
        packageId: packageItem._id,
        package: {
          name: packageItem.name,
          description: packageItem.description,
          categoryName: category?.name ?? null,
          images: packageItem.images,
          pricePerPerson: packageItem.pricePerPerson,
          minimumGuests: packageItem.minimumGuests,
          menuItems: packageItem.menuItems,
          additionalInfo: packageItem.additionalInfo,
        },
        eventDate: isoDate(seed.eventOffsetDays),
        eventLocation: seed.eventLocation,
        guestCount: seed.guestCount,
        specialRequirements: seed.specialRequirements ?? "",
        pricePerPerson: packageItem.pricePerPerson,
        totalAmount,
        status: seed.status,
        paymentStatus: seed.paid ? "paid" : "pending",
        ...(seed.review
          ? {
              review: {
                rating: seed.review.rating,
                comment: seed.review.comment,
                createdAt: new Date(Date.now() - Math.abs(seed.eventOffsetDays) * DAY + DAY),
              },
            }
          : {}),
        statusHistory,
        createdAt: new Date(baseTime),
        updatedAt,
      };
      await bookingsCollection.insertOne(booking);

      if (seed.paid) {
        paidIndex += 1;
        const transaction: PaymentTransaction = {
          _id: new ObjectId(),
          tranId: `SEED-${bookingId.toHexString().slice(-10).toUpperCase()}-${paidIndex}`,
          bookingId,
          customerId,
          managerId,
          customerName: customer.name ?? "",
          customerEmail: customer.email ?? "",
          managerName: managerAccount.businessName || managerAccount.name || "Catering manager",
          amount: totalAmount,
          currency: "BDT",
          provider: "stripe",
          status: "paid",
          gatewayValId: `SEEDVAL-${paidIndex}`,
          paymentMethod: "Visa",
          bankTransactionId: `SEEDBANK-${paidIndex}`,
          createdAt: updatedAt,
          updatedAt,
        };
        await transactionsCollection.insertOne(transaction);
      }
    }
    console.log(`Demo bookings created: ${bookingSeeds.length} (paid transactions: ${paidIndex})`);
  }

  console.log("");
  console.log("Seed complete. Demo accounts (change SEED_PASSWORD before seeding a public deployment):");
  console.log(`  Admin:             admin@caterpro.com / ${seedPassword}`);
  console.log(`  Catering manager:  manager@caterpro.com / ${seedPassword}`);
  console.log(`  Catering manager:  manager2@caterpro.com / ${seedPassword}`);
  console.log(`  Customer:          customer@caterpro.com / ${seedPassword}`);
  console.log(`  Customer:          customer2@caterpro.com / ${seedPassword}`);
}

run()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Seed failed:", error);
    process.exit(1);
  });
