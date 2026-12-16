export interface IdentityKeys {
  encKeyPair: CryptoKeyPair;
  signKeyPair: CryptoKeyPair;
  rsaEncPub: string;
  rsaSignPub: string;
  fingerprint: string;
}

export interface AuthUser {
  username: string;
  displayName: string;
  bio?: string;
  role: 'user' | 'admin';
  rsaEncPub?: string;
  rsaSignPub?: string;
  encryptedVault?: string;
  vaultIv?: string;
  vaultSalt?: string;
}

export interface ContactUser {
  id: number;
  username: string;
  displayName: string;
  bio?: string;
  rsaEncPub: string;
  rsaSignPub: string;
  lastSeen?: string;
  online: boolean;
}

export interface GroupMemberInfo {
  username: string;
  displayName: string;
  role: 'owner' | 'admin' | 'member';
  rsaEncPub: string;
  online?: boolean;
}

export interface GroupJoinRequest {
  username: string;
  displayName: string;
  invitedBy: string;
  rsaEncPub: string;
  createdAt: string;
}

export interface GroupInfo {
  id: number;
  name: string;
  description: string;
  createdBy: string;
  requireAdminApproval?: boolean;
  adminOnlyMessaging?: boolean;
  allowMembersToAdd?: boolean;
  allowMembersToEdit?: boolean;
  isSearchable?: boolean;
  maxMembers?: number;
  myRole?: 'owner' | 'admin' | 'member';
  wrappedGroupKey: string;
  memberCount?: number;
  members: string[];
  memberDetails?: GroupMemberInfo[];
  pendingRequests?: GroupJoinRequest[];
}

export interface SearchGroupResult {
  id: number;
  name: string;
  description: string;
  createdBy: string;
  memberCount: number;
  maxMembers: number;
  isMember: boolean;
  hasRequested: boolean;
}

export interface StatusItem {
  id: number;
  username: string;
  display_name: string;
  content: string;
  bg_theme: string;
  media_type?: 'text' | 'image' | 'video';
  media_data?: string | null;
  duration_hours?: number;
  is_pinned?: boolean;
  privacy?: 'everyone' | 'contacts';
  block_screenshots?: boolean;
  view_count?: number;
  viewers?: string[];
  created_at: string;
  expires_at: string;
}

export interface WireMessage {
  id: number;
  packet_id: string;
  chat_type: 'direct' | 'group';
  room_key: string;
  sender: string;
  receiver: string;
  seq_num: number;
  msg_kind: 'text' | 'file';
  file_name?: string | null;
  iv: string;
  ciphertext: string;
  wrapped_key_for_receiver?: string | null;
  wrapped_key_for_sender?: string | null;
  signature: string;
  sha256_hash: string;
  was_tampered?: boolean;
  is_read?: boolean;
  isReplay?: boolean;
  created_at: string;
}

export interface DecryptedMessage {
  id: number;
  packetId: string;
  sender: string;
  receiver: string;
  seqNum: number;
  kind: 'text' | 'file' | 'alert';
  text: string;
  fileName?: string | null;
  fileDataUrl?: string;
  iv: string;
  ciphertext: string;
  isRead?: boolean;
  createdAt: string;
  verified: boolean;
}