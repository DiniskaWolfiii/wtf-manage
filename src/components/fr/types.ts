import type { CrewLifecycleEvent, CrewProfile, CrewStatus } from '@/lib/crew-profiles';

export type { CrewLifecycleEvent, CrewProfile, CrewStatus };

export interface DepartmentItem {
  id: number;
  name: string;
  parentDepartmentId: number | null;
  hideFromOrgChart: boolean;
  isConfidential: boolean;
  keycloakGroupId: string | null;
  keycloakGroupName: string | null;
}

export interface CrewRoleItem {
  departmentId: number;
  departmentName: string;
  hideFromOrgChart: boolean;
  isConfidential: boolean;
  position: string;
  sortOrder: number;
}

export interface SkillCatalogItem {
  id: number;
  name: string;
  category: string;
  levels: string[];
}

export interface CrewSkillItem {
  skillId: number;
  skillName: string;
  category: string;
  level: string;
}

export interface FrUserItem {
  id: string;
  username: string;
  avatarUrl?: string;
  isCrew: boolean;
  status: CrewStatus | null;
  joinedAt: string | null;
  offboardedAt: string | null;
  hasMasterProfile: boolean;
  roles: CrewRoleItem[];
  skills: CrewSkillItem[];
}

export type FrSection = 'crew' | 'departments' | 'skills';

export interface FrStatusMessage {
  type: 'success' | 'warning' | 'error';
  text: string;
}
