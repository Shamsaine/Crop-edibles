export type UserRole = 'buyer' | 'seller' | 'admin';
export interface User { id: string; name: string; email: string; phone: string; city: string; state: string; bio: string; profileImage: string; dateOfBirth: string; gender: string; location: string; occupation: string; role: UserRole; accountType: 'buyer' | 'seller'; hasPassword: boolean; googleLinked: boolean; emailVerified: boolean }
export const CATEGORIES = ['Snacks', 'Oils', 'Spices', 'Grains'] as const;
export interface Product {
  id: string; sellerId: string; name: string; description: string; category: typeof CATEGORIES[number];
  featured: boolean; basePriceMinor: number; saleKind: 'promo' | 'flash' | null; salePriceMinor: number | null; saleStartsAt: string | null; saleEndsAt: string | null; onSale: boolean; unitsSold: number;
  origin: string; priceMinor: number; price: number; image: string; images: string[]; unit: string;
  rating: number; reviewsCount: number; tags: string[]; vendorName: string; stock: number; active: boolean; sellerActive: boolean; adminDelisted: boolean; flagged: boolean; moderationReason: string;
}
export interface CartItem { product: Product; quantity: number; selectedSize: string }
export interface Cart { items: CartItem[]; subtotalMinor: number }
export interface Address {
  id: string; label: string; recipientName: string; phone: string; line1: string; line2: string;
  city: string; state: string; postalCode: string; isDefault: boolean;
}
export type OrderStatus = 'Awaiting Payment' | 'Confirmed' | 'Processed' | 'In Transit' | 'Delivered' | 'Cancelled';
export interface OrderItem {
  id: string; productId: string; sellerId: string; productName: string; productImage: string;
  unit: string; quantity: number; unitPriceMinor: number; totalMinor: number; status: OrderStatus; reviewed: boolean;
}
export interface Order {
  cancellationTicketId?: string;
  id: string; createdAt: string; status: OrderStatus; paymentMethod: 'cod' | 'flutterwave'; paymentProvider?: 'flutterwave' | 'legacy'; paymentStatus: string; deliveryPriority: 'normal' | 'urgent';
  subtotalMinor: number; deliveryFeeMinor: number; totalMinor: number; address: Address; items: OrderItem[];
  paymentReference?: string;
}
export interface VendorApplication {
  id: string; businessName: string; legalEntityName: string; registrationNumber: string; legacyRegistrationNumber?: string; businessRegistrationNumber: string; images: string[]; category: string;
  location: string; phone?: string; description?: string; status: 'Pending' | 'Approved' | 'Rejected'; adminNotes?: string;
  contactPerson?: { name: string; email: string; phone: string }; createdAt?: string;
}
export interface Review { id: string; rating: number; comment: string; name: string; createdAt: string }
export type TicketStatus = 'Open' | 'Closed' | 'Resolved';
export interface SupportTicket {
 id:string;ticketNumber:string;subject:string;category:string;priority:'Low'|'Normal'|'High';
 openedBy:string;openedByName:string;openedByRole:string;customerName:string;orderId:string|null;orderItemId:string|null;
 productName:string;vendorName:string;reason:string;status:TicketStatus;resolution:string|null;
 createdAt:string;updatedAt:string;closedAt:string|null;resolvedAt:string|null;messageCount:number;
 messages:{id:string;senderId:string;sender:string;senderName:string;senderRole:string;message:string;createdAt:string}[];
 events:{id:string;actorId:string|null;actorName:string;actorRole:string|null;action:string;note:string;createdAt:string}[];
}
export type Dispute = SupportTicket;
export interface ShopConfig { googleClientId: string; currency: string; deliveryFeeMinor: number; urgentDeliveryFeeMinor: number; paymentExpiryMinutes: number; payments: { cod: boolean; flutterwave: boolean } }
