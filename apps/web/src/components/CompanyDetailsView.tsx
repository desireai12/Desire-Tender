'use client';

import React, { useState, useEffect } from 'react';
import { 
  Building2, 
  Search, 
  Plus, 
  Edit3, 
  Trash2, 
  FileText, 
  Phone, 
  Mail, 
  MapPin, 
  Award, 
  CheckCircle2, 
  AlertCircle, 
  Download, 
  Briefcase, 
  ShieldCheck, 
  TrendingUp, 
  Users, 
  Wrench, 
  X, 
  Loader2,
  ExternalLink,
  Upload
} from 'lucide-react';
import { API_BASE_URL } from '@/lib/api';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import {
  COMPANY_MASTER_FILTER_OPTIONS,
  filterCompanyMasterRecords,
  formatCompanyFinancialMetric,
} from '@/lib/new-eligibility/eligibilityUiAdapter';

export interface CompanyRegistration {
  id?: string;
  department: string;
  class: string;
  number: string;
  validity: string;
  file_name: string;
  file_url?: string;
  uploaded_at?: string;
  verified?: boolean;
}

export interface CompanyRecord {
  id: string;
  name: string;
  type: 'Desire Energy' | 'Primary Bidder' | 'JV Partner' | 'Competitor' | 'Project Concessionaire / SPV' | 'Other';
  profile: string;
  registered_address: string;
  corporate_address: string;
  contact_details: {
    phone?: string;
    mobile?: string;
    email?: string;
    contact_person?: string;
    authorized_signatory?: string;
  };
  cin_registration: string;
  gst_number: string;
  pan_number: string;
  annual_turnover: Record<string, any>;
  average_turnover: number;
  net_worth: number;
  solvency: number;
  solvency_amount?: number;
  technical_experience: string;
  past_projects: any[];
  work_orders: any[];
  client_details: string[];
  sector_experience: string[];
  equipment_machinery: string[];
  manpower_technical_staff: string[];
  certifications: string[];
  statutory_docs: string[];
  registrations?: CompanyRegistration[];
  uploaded_documents: any[];
}

export const CompanyDetailsView: React.FC = () => {
  const [companies, setCompanies] = useState<CompanyRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>('All');
  const [selectedCompany, setSelectedCompany] = useState<CompanyRecord | null>(null);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  // Registration Modal State (Cannot be saved without uploaded file)
  const [isRegModalOpen, setIsRegModalOpen] = useState<boolean>(false);
  const [regTargetCompany, setRegTargetCompany] = useState<CompanyRecord | null>(null);
  const [regDepartment, setRegDepartment] = useState<string>('');
  const [regClass, setRegClass] = useState<string>('');
  const [regNumber, setRegNumber] = useState<string>('');
  const [regValidity, setRegValidity] = useState<string>('');
  const [regFile, setRegFile] = useState<File | null>(null);
  const [regFileError, setRegFileError] = useState<string | null>(null);

  // Form State for Add / Edit
  const [formData, setFormData] = useState<Partial<CompanyRecord>>({
    name: '',
    type: 'JV Partner',
    profile: '',
    registered_address: '',
    corporate_address: '',
    contact_details: { phone: '', mobile: '', email: '', contact_person: '' },
    cin_registration: '',
    gst_number: '',
    pan_number: '',
    average_turnover: 0,
    net_worth: 0,
    solvency: 0,
    technical_experience: '',
    past_projects: [],
    work_orders: [],
    client_details: [],
    sector_experience: [],
    equipment_machinery: [],
    manpower_technical_staff: [],
    certifications: [],
    statutory_docs: [],
    uploaded_documents: []
  });

  // Fetch Companies on Mount
  const fetchCompanies = async () => {
    setLoading(true);
    let loaded: CompanyRecord[] = [];
    try {
      const res = await fetch(`${API_BASE_URL}/companies`);
      if (res.ok) {
        const data = await res.json();
        if (data.companies && Array.isArray(data.companies)) {
          loaded = data.companies;
        }
      }
    } catch (e) {}

    if (loaded.length === 0 && isSupabaseConfigured && supabase) {
      try {
        const { data: dbComps } = await supabase.from('companies').select('*').order('created_at', { ascending: false });
        if (dbComps && dbComps.length > 0) loaded = dbComps as CompanyRecord[];
      } catch (e) {}
    }

    if (loaded.length === 0) {
      loaded = [
        {
          id: 'comp-desire-01',
          name: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED',
          type: 'Desire Energy',
          profile: 'Leading Indian Water & Solar Infrastructure Company managing 1,00,000+ villages under Jal Jeevan Mission, PM-Kusum, and RHDS pipe networks.',
          registered_address: '401, Manupasana Tower, C-Scheme, Jaipur - 302001, Rajasthan',
          corporate_address: '401, Manupasana Tower, C-Scheme, Jaipur - 302001, Rajasthan',
          contact_details: { phone: '0141-4050855', mobile: '7230037296', email: 'tenders@desireenergy.com', contact_person: 'Dharmesh Khandelwal (Director)' },
          cin_registration: 'U40106RJ2011PTC034878',
          gst_number: '24AAECD3266E1ZZ',
          pan_number: 'AAECD3266E',
          annual_turnover: { 'FY 2021-22': 100.83, 'FY 2022-23': 201.53, 'FY 2023-24': 350.66, 'FY 2024-25': 263.63, 'FY 2025-26': 256.52 },
          average_turnover: 271.94,
          net_worth: 52.62,
          solvency: 72.18,
          solvency_amount: 72.18,
          technical_experience: 'Executed 120+ km HDPE/DI Water Pipelines, 5 OHSRs, 50+ MW Solar PV Plants.',
          past_projects: ['Jal Jeevan Mission Balotra Package', 'PM-Kusum Component-B Rajasthan (Rs 94 Cr)', 'RHDS Water Supply Network'],
          work_orders: [],
          client_details: ['RUDSICO', 'SWSM UP'],
          sector_experience: ['Rural Water Supply (JJM)', 'Solar PV Water Pumps', 'Bulk Water Pipeline EPC', 'Lift Irrigation Schemes'],
          equipment_machinery: ['10 Heavy Excavators', '3 Vermeer HDD Machines', '15 Mobile Generator Sets', '4 Transit Mixers', '2 Concrete Batching Units'],
          manpower_technical_staff: ['45 Degree Civil & Electrical Engineers', '120 Certified Pipeline Technicians', '8 Quality Control Managers'],
          certifications: ['ISO 9001:2015', 'ISO 14001:2015', 'ISO 45001:2018', 'CMMI Level-5'],
          statutory_docs: ['GST Registration Certificate (Gujarat & Rajasthan)', 'PAN Card', 'EPF Registration', 'ESI Registration', 'Udyam Registration UDYAM-RJ-17-0025258'],
          registrations: [],
          uploaded_documents: []
        },
        {
          id: 'comp-vhp-04',
          name: 'VINOD H PATEL',
          type: 'JV Partner',
          profile: 'Govt Approved AA Class Contractor (Gujarat WRD & R&B) specializing in Bulk Water Supply Pipelines, Pumping Stations, and Civil Infrastructure.',
          registered_address: 'First Floor, F-21/22, Perfect Plaza, Radhanpur Road, Mehsana - 384002, Gujarat',
          corporate_address: 'First Floor, F-21/22, Perfect Plaza, Radhanpur Road, Mehsana - 384002, Gujarat',
          contact_details: { phone: '02762-253598', mobile: '9825012345', email: 'vinodhpatel@gmail.com', contact_person: 'Patel Mit Vinodchandra / Vinod H. Patel' },
          cin_registration: 'GUJ-MEH-PARTNERSHIP-1996',
          gst_number: '24AATFV4986F1ZH',
          pan_number: 'AATFV4986F',
          annual_turnover: { 'FY 2020-21': 160.90, 'FY 2021-22': 131.77, 'FY 2022-23': 249.61, 'FY 2023-24': 280.15, 'FY 2024-25': 134.55 },
          average_turnover: 191.39,
          net_worth: 33.37,
          solvency: 20.00,
          solvency_amount: 25.00,
          technical_experience: 'Executed Palanpur Group Water Supply Package 2 (Rising/Gravity DI/PVC Pipeline & Pumping Station) worth Rs 99.41 Cr (VHP Share Rs 84.49 Cr, Escalated Rs 112.37 Cr), 150+ km DI/HDPE pipeline projects in Gujarat WRD & GWSSB',
          past_projects: ['Palanpur Group Water Supply Package 2 (Rs 99.41 Cr)', 'Mehsana Water Pipeline Network', 'Banaskantha Lift Irrigation Project'],
          work_orders: [],
          client_details: ['Executive Engineer, PHED/WRD Palanpur', 'GWSSB Gujarat', 'R&B Department Gujarat'],
          sector_experience: ['Bulk Water Supply Pipelines (DI/MS/HDPE)', 'Water Pumping Stations & Headworks', 'Irrigation & Pipeline Distribution'],
          equipment_machinery: ['8 Heavy Excavators', '2 Fully Automatic Concrete Batching Plants', '4 Transit Mixers', '12 DG Sets', '6 Mobile Mixers', '2 Compactor Rollers'],
          manpower_technical_staff: ['25 Degree Civil Engineers', '8 Mechanical Supervisors', '50 Certified Site Technicians'],
          certifications: ['AA Class Civil Contractor Registration (Gujarat WRD & R&B)', 'Gujarat Electrical Contractor License', 'EPF Registration', 'ROF Registration Certificate'],
          statutory_docs: ['GST Registration Certificate', 'PAN Card (AATFV4986F)', 'Partnership Deed', 'CA Net Worth & Turnover Certificate (UDIN: 25124129BMGTGD3142)'],
          uploaded_documents: []
        },
        {
          id: 'comp-aapl-05',
          name: 'ADROIT ASSOCIATES PRIVATE LIMITED',
          type: 'JV Partner',
          profile: 'Indore based Infrastructure & Water Engineering company with Class "A" PWD registration (Chhattisgarh & MP), executing Lift Irrigation, Water Supply, and SBR Sewage Treatment Plants since 1987. Official 25% JV Partner with Desire Energy for Vapi Karvad Project.',
          registered_address: '01/101, Satguru Prime 11, Scheme No 140 Main Road, Indore - 452016, Madhya Pradesh',
          corporate_address: '01/101, Satguru Prime 11, Scheme No 140 Main Road, Indore - 452016, Madhya Pradesh',
          contact_details: { phone: '0731-4045600', mobile: '9425054321', email: 'adroitassociates@gmail.com', contact_person: 'Rajendra Purandare (Director, B.E. Mech - 39+ yrs exp)' },
          cin_registration: 'U45100MP2019PTC049757',
          gst_number: '23AASCA8055A1ZX',
          pan_number: 'AASCA8055A',
          annual_turnover: { 'FY 2020-21': 30.45, 'FY 2021-22': 32.80, 'FY 2022-23': 37.66, 'FY 2023-24': 39.01, 'FY 2024-25': 36.18 },
          average_turnover: 35.22,
          net_worth: 14.27,
          solvency: 10.00,
          solvency_amount: 10.00,
          technical_experience: 'Executed Roshni-1 Multi-Village Rural Water Supply Scheme (Rs 46.73 Cr), Rani Durgawati Lift Irrigation Project (Rs 20.32 Cr), Gobra Nawapara 7.6 MLD SBR Sewage Treatment Plant (Rs 15.48 Cr), 100+ km DI & HDPE distribution pipelines.',
          past_projects: [
            'Roshni-1 Multi-Village Rural Water Supply Scheme (Rs 46.73 Cr)',
            'Rani Durgawati Lift Irrigation Project (Rs 20.32 Cr)',
            'Gobra Nawapara 7.6 MLD SBR STP (Rs 15.48 Cr)',
            'Vapi Karvad Water Supply Scheme (JV with Desire Energy - 25% Share, Rs 31.80 Cr)'
          ],
          work_orders: [],
          client_details: ['Madhya Pradesh Jal Nigam Maryadit (MPJNM)', 'Chhattisgarh PWD & PHE', 'WRD Madhya Pradesh', 'Vapi Notified Area Authority (VNAA)'],
          sector_experience: ['Rural Water Supply Schemes (JJM)', 'Lift Irrigation Schemes', 'SBR Sewage Treatment Plants (STP)', 'DI & HDPE Piped Water Distribution Networks'],
          equipment_machinery: [
            '6 Heavy Hydraulic Excavators',
            '2 Vermeer Directional Drilling Units',
            '3 Concrete Transit Mixers',
            '8 Mobile Diesel Generators (62.5 - 125 kVA)',
            '4 High-pressure Hydrostatic Testing Pumps',
            '3 Dewatering Submersible Pumps'
          ],
          manpower_technical_staff: [
            'Rajendra Purandare (Director / Project In-Charge - B.E. Mech, 39 yrs exp)',
            'Vandana Purandare (Director)',
            'Jay Purandare (Director / Civil Engineer)',
            '18 Degree Civil & Mechanical Engineers',
            '6 Quality Control Supervisors',
            '35 Certified Pipeline Technicians'
          ],
          certifications: [
            'Class "A" Registration with PWD Chhattisgarh (CGeR21408)',
            'Class "A" Registration with MP PWD',
            'ISO 9001:2015 Quality Management System',
            'EPFO Registration (MIND0128956000)',
            'ESIC Registration (23000456120000999)'
          ],
          statutory_docs: [
            'Certificate of Incorporation (CIN: U45100MP2019PTC049757)',
            'GST Registration Certificate (MP: 23AASCA8055A1ZX / CG: 22AASCA8055A1ZV)',
            'PAN Card (AASCA8055A)',
            'CA Net Worth & Turnover Certificate (Fadnis & Gupte LLP - UDIN Certified)',
            'Bank Solvency Certificate (Union Bank of India / HDFC Bank)',
            'Joint Venture Agreement with DESPL (75% DESPL : 25% AAPL for Vapi Karvad)'
          ],
          uploaded_documents: [
            'CA Certificate-AAPL.pdf',
            'EPFO_Registration-AAPL.pdf',
            'ESIC_Registration-AAPL.pdf',
            'Form 26-AAPL.pdf',
            'Form 27-AAPL.pdf',
            'Form 3 Details of Machinery Equipment and work Plan-AAPL.pdf',
            'Form-22-Affidavite-AAPL.pdf',
            'Form-23-Litigation Record-AAPL.pdf',
            'Form-24-No Contract Abandonment-AAPL.pdf',
            'Form-28-Undertaking for Site Visit-AAPL.pdf',
            'Form-29-Undertaking for Sub-Contractor-AAPL.pdf',
            'GST-AAPL.pdf',
            'PAN-AAPL.pdf',
            'Registration-AAPL.pdf'
          ]
        },
        {
          id: 'comp-divija-02',
          name: 'DIVIJA CONSTRUCTION',
          type: 'JV Partner',
          profile: 'Specialized Sewerage, Drainage & Underground Utilities Contractor.',
          registered_address: 'Plot No. 12, Sector 5, Vidyadhar Nagar, Jaipur, Rajasthan',
          corporate_address: 'Plot No. 12, Sector 5, Vidyadhar Nagar, Jaipur, Rajasthan',
          contact_details: { phone: '0141-2233445', mobile: '9829011223', email: 'divija.infra@gmail.com', contact_person: 'Rajesh Sharma (Partner)' },
          cin_registration: 'RJ-JPR-2016-09871',
          gst_number: '08AABFD8899K1Z5',
          pan_number: 'AABFD8899K',
          annual_turnover: { 'FY 2021-22': 32.50, 'FY 2022-23': 36.80, 'FY 2023-24': 41.74 },
          average_turnover: 37.01,
          net_worth: 6.58,
          solvency: 10.00,
          solvency_amount: 10.00,
          technical_experience: 'Executed 136 km Sewer Network in Jaipur DLB, 8 MLD Sewage Pumping Station, DWC & RCC NP3 Pipe Jacking',
          past_projects: ['RUDSICO Jaipur Sewerage Scheme', 'Kota Drainage Project'],
          work_orders: [],
          client_details: ['RUDSICO', 'Jaipur Nagar Nigam', 'DLB Rajasthan'],
          sector_experience: ['Underground Sewerage Network', 'STP Sewage Pumping Stations', 'Micro-tunneling'],
          equipment_machinery: ['4 Trench Excavators', '2 Dewatering Pumps', '1 Pipe Jacking Unit'],
          manpower_technical_staff: ['15 Civil Engineers', '40 Sewerage Technicians'],
          certifications: ['ISO 9001:2015', 'Class-AA DLB License'],
          statutory_docs: ['GST Registration', 'PAN Card', 'Labor License'],
          uploaded_documents: []
        },
        {
          id: 'comp-lt-03',
          name: 'LARSEN & TOUBRO LIMITED (WATER & EFFLUENT IC)',
          type: 'Competitor',
          profile: 'Major Indian Infrastructure Conglomerate with dominant market share in mega water supply & STP EPC contracts.',
          registered_address: 'L&T House, Ballard Estate, Mumbai - 400001, Maharashtra',
          corporate_address: 'Mount Poonamallee Road, Manapakkam, Chennai - 600089, Tamil Nadu',
          contact_details: { phone: '022-67525656', email: 'infrawater@larsentoubro.com', contact_person: 'Bidding Lead Water IC' },
          cin_registration: 'L99999MH1946PLC004768',
          gst_number: '27AAACL0140P1ZM',
          pan_number: 'AAACL0140P',
          annual_turnover: { 'FY 2021-22': 156521.00, 'FY 2022-23': 183341.00, 'FY 2023-24': 221113.00 },
          average_turnover: 186991.67,
          net_worth: 89115.00,
          solvency: 5000.00,
          solvency_amount: 5000.00,
          technical_experience: 'Executed thousands of km DI/MS/HDPE transmission pipelines, mega lift irrigation schemes, 100+ MLD STPs across India.',
          past_projects: ['Mega Regional Water Grid Gujarat', 'Kaleshwaram Lift Irrigation', 'Delhi STP Network'],
          work_orders: [],
          client_details: ['GWSSB Gujarat', 'Telangana WRD', 'DJB Delhi', 'CPWD'],
          sector_experience: ['Mega Water Supply', 'Lift Irrigation', 'WTP / STP', 'Industrial Water Systems'],
          equipment_machinery: ['Fleet of 500+ Heavy Machines', 'Automated HDD rigs', 'Pipeline laying barges'],
          manpower_technical_staff: ['10,000+ Engineers and Technical Staff'],
          certifications: ['ISO 9001:2015', 'ISO 14001:2015', 'ISO 45001:2018', 'Special Class Contractor'],
          statutory_docs: ['All Pan India Statutory Clearances'],
          uploaded_documents: []
        }
      ];
    }

    setCompanies(loaded);
    setLoading(false);
  };


  useEffect(() => {
    fetchCompanies();
  }, []);

  const handleOpenAdd = () => {
    setFormData({
      id: `comp-${Date.now()}`,
      name: '',
      type: 'JV Partner',
      profile: '',
      registered_address: '',
      corporate_address: '',
      contact_details: { phone: '', mobile: '', email: '', contact_person: '' },
      cin_registration: '',
      gst_number: '',
      pan_number: '',
      average_turnover: 0,
      net_worth: 0,
      solvency: 0,
      technical_experience: '',
      past_projects: [],
      work_orders: [],
      client_details: [],
      sector_experience: [],
      equipment_machinery: [],
      manpower_technical_staff: [],
      certifications: [],
      statutory_docs: [],
      uploaded_documents: []
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (comp: CompanyRecord) => {
    setFormData(comp);
    setIsModalOpen(true);
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name) return;

    setIsSaving(true);
    const savePayload = {
      ...formData,
      id: formData.id || `comp-${Date.now()}`
    };

    try {
      await fetch(`${API_BASE_URL}/companies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(savePayload)
      });
    } catch (e) {}

    if (isSupabaseConfigured && supabase) {
      try {
        await supabase.from('companies').upsert(savePayload, { onConflict: 'id' });
      } catch (e) {}
    }

    await fetchCompanies();
    setIsSaving(false);
    setIsModalOpen(false);
  };

  const handleDeleteCompany = async (id: string) => {
    if (!confirm('Are you sure you want to delete this master company record?')) return;
    try {
      await fetch(`${API_BASE_URL}/companies/${id}`, { method: 'DELETE' });
    } catch (e) {}

    if (isSupabaseConfigured && supabase) {
      try {
        await supabase.from('companies').delete().eq('id', id);
      } catch (e) {}
    }
    setCompanies(prev => prev.filter(c => c.id !== id));
  };

  const handleOpenAddReg = (comp: CompanyRecord) => {
    setRegTargetCompany(comp);
    setRegDepartment('');
    setRegClass('');
    setRegNumber('');
    setRegValidity('');
    setRegFile(null);
    setRegFileError(null);
    setIsRegModalOpen(true);
  };

  const handleSaveRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regFile) {
      setRegFileError('Cannot save registration without an uploaded certificate file.');
      return;
    }
    if (!regDepartment || !regClass || !regNumber || !regValidity || !regTargetCompany) {
      setRegFileError('All registration fields are required.');
      return;
    }

    const newReg: CompanyRegistration = {
      id: `reg-${Date.now()}`,
      department: regDepartment.trim(),
      class: regClass.trim(),
      number: regNumber.trim(),
      validity: regValidity.trim(),
      file_name: regFile.name,
      uploaded_at: new Date().toISOString(),
      verified: true
    };

    const updatedCompany: CompanyRecord = {
      ...regTargetCompany,
      registrations: [...(regTargetCompany.registrations || []), newReg]
    };

    setCompanies(prev => prev.map(c => c.id === updatedCompany.id ? updatedCompany : c));
    if (selectedCompany && selectedCompany.id === updatedCompany.id) {
      setSelectedCompany(updatedCompany);
    }

    try {
      await fetch(`${API_BASE_URL}/companies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedCompany)
      });
    } catch (e) {}

    if (isSupabaseConfigured && supabase) {
      try {
        await supabase.from('companies').upsert(updatedCompany, { onConflict: 'id' });
      } catch (e) {}
    }

    setIsRegModalOpen(false);
    setRegFile(null);
    setRegDepartment('');
    setRegClass('');
    setRegNumber('');
    setRegValidity('');
  };

  const filteredCompanies = filterCompanyMasterRecords(companies, selectedTypeFilter, searchQuery);

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 glass-card p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1426]">
        <div>
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-800 font-semibold">
              <Building2 className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-wide">Master Company Database</h1>
              <p className="text-xs text-slate-600 dark:text-slate-400 font-medium">
                Centralized corporate records for Desire Energy, JV Partners, Competitors, and Bidding Consortiums.
              </p>
            </div>
          </div>
        </div>

        <button
          onClick={handleOpenAdd}
          className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-900/20 transition-all shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add Master Company</span>
        </button>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 glass-card p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1426]">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
          <input
            type="text"
            placeholder="Search company name, GST, profile..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-4 py-2 text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
        </div>

        <div className="flex items-center space-x-2 w-full sm:w-auto overflow-x-auto">
          {COMPANY_MASTER_FILTER_OPTIONS.map((type) => (
            <button
              key={type}
              onClick={() => setSelectedTypeFilter(type)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all shrink-0 cursor-pointer ${
                selectedTypeFilter === type
                  ? 'bg-emerald-700 dark:bg-emerald-600 text-white font-bold shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {type}
            </button>
          ))}
        </div>
      </div>

      {/* Loading State */}
      {loading ? (
        <div className="flex flex-col items-center justify-center p-12 glass-card rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3 bg-white dark:bg-[#0b1426]">
          <Loader2 className="w-8 h-8 text-emerald-600 animate-spin" />
          <span className="text-xs text-slate-500 dark:text-slate-400 font-medium font-mono">Loading master companies database...</span>
        </div>
      ) : filteredCompanies.length === 0 ? (
        <div className="flex flex-col items-center justify-center p-12 glass-card rounded-2xl border border-slate-200 dark:border-slate-800 text-center space-y-3 bg-white dark:bg-[#0b1426]">
          <Building2 className="w-10 h-10 text-slate-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">No Companies Found</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
            No company profiles match your current search or filter criteria. Click "Add Master Company" to create one.
          </p>
        </div>
      ) : (
        /* Company Cards Grid */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredCompanies.map((comp) => (
            <div
              key={comp.id}
              className="glass-card p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1426] hover:border-emerald-500/50 transition-all flex flex-col justify-between space-y-4 group shadow-sm"
            >
              {/* Top Meta */}
              <div className="space-y-3">
                <div className="flex items-start justify-between">
                  <div className="space-y-1">
                    <span
                      className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold tracking-wider ${
                        comp.type === 'Desire Energy'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                          : comp.type === 'Primary Bidder'
                          ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300 border border-sky-300 dark:border-sky-800'
                          : comp.type === 'JV Partner'
                          ? 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300 border border-purple-300 dark:border-purple-800'
                          : comp.type === 'Competitor'
                          ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border border-rose-300 dark:border-rose-800'
                          : comp.type === 'Project Concessionaire / SPV'
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {comp.type}
                    </span>
                    <h3 className="text-sm font-bold text-slate-900 group-hover:text-teal-800 transition-colors line-clamp-1">
                      {comp.name}
                    </h3>
                  </div>

                  <div className="flex items-center space-x-1 opacity-80 group-hover:opacity-100">
                    <button
                      onClick={() => handleOpenEdit(comp)}
                      className="p-1.5 rounded-lg bg-white/5 hover:bg-teal-800/20 text-slate-600 hover:text-teal-800 transition-all"
                      title="Edit Company"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    {comp.type !== 'Desire Energy' && comp.type !== 'Primary Bidder' && (
                      <button
                        onClick={() => handleDeleteCompany(comp.id)}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-100 text-slate-600 hover:text-rose-800 font-bold transition-all"
                        title="Delete Company"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-xs text-slate-700 font-medium leading-relaxed line-clamp-2">
                  {comp.profile || 'No corporate profile summary available.'}
                </p>

                {/* Financial Metrics Summary */}
                <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-slate-100 border border-slate-200 border border-slate-200 text-center">
                  <div>
                    <span className="text-[10px] font-mono text-slate-700 font-medium uppercase block">Avg Turnover</span>
                    <span className="text-xs font-bold text-teal-800">{formatCompanyFinancialMetric(comp.average_turnover)}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono text-slate-700 font-medium uppercase block">Net Worth</span>
                    <span className="text-xs font-bold text-teal-800 font-bold">{formatCompanyFinancialMetric(comp.net_worth)}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono text-slate-700 font-medium uppercase block">Solvency</span>
                    <span className="text-xs font-bold text-amber-900 font-bold">{formatCompanyFinancialMetric(comp.solvency)}</span>
                  </div>
                </div>

                {/* Identifiers & Details */}
                <div className="space-y-1.5 text-xs text-slate-700 font-medium pt-1">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-700 font-medium">GSTIN:</span>
                    <span className="font-mono text-slate-900 text-[11px] font-semibold">{comp.gst_number || 'N/A'}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-700 font-medium">PAN:</span>
                    <span className="font-mono text-slate-900 text-[11px] font-semibold">{comp.pan_number || 'N/A'}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-700 font-medium">CIN:</span>
                    <span className="font-mono text-slate-900 text-[11px] font-semibold truncate max-w-[160px]">{comp.cin_registration || 'N/A'}</span>
                  </div>
                </div>
              </div>

              {/* Bottom Actions */}
              <div className="pt-3 border-t border-slate-200 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCompany(comp)}
                  className="flex-1 py-2 rounded-xl bg-white/5 hover:bg-teal-50 text-teal-800 border border-slate-200 text-xs font-semibold flex items-center justify-center space-x-1.5 transition-all cursor-pointer"
                >
                  <Briefcase className="w-3.5 h-3.5" />
                  <span>View Profile</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenAddReg(comp)}
                  className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 text-xs font-semibold flex items-center space-x-1 hover:bg-emerald-100 transition-all cursor-pointer"
                  title="Upload Registration Certificate"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>+ Reg</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* View Full Profile Modal */}
      {selectedCompany && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-3xl border border-slate-200 p-6 md:p-8 space-y-6">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div className="space-y-1">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-teal-100 text-teal-900 border border-teal-300 font-bold border border-teal-200">
                  {selectedCompany.type}
                </span>
                <h2 className="text-xl font-bold text-slate-900">{selectedCompany.name}</h2>
                <p className="text-xs text-slate-700 font-medium">{selectedCompany.registered_address}</p>
              </div>
              <button
                onClick={() => setSelectedCompany(null)}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-700 font-medium hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Profile Overview */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-slate-600">
              <div className="space-y-4">
                <div className="space-y-2">
                  <h4 className="font-semibold text-teal-800 font-semibold uppercase tracking-wider text-[11px] font-mono">Company Summary</h4>
                  <p className="leading-relaxed text-slate-600 bg-slate-100 border border-slate-200 p-3.5 rounded-xl border border-slate-200">
                    {selectedCompany.profile || 'No corporate summary.'}
                  </p>
                </div>

                <div className="space-y-2">
                  <h4 className="font-semibold text-teal-800 font-semibold uppercase tracking-wider text-[11px] font-mono">Contact & Representation</h4>
                  <div className="bg-slate-100 border border-slate-200 p-3.5 rounded-xl border border-slate-200 space-y-2">
                    <div className="flex items-center space-x-2">
                      <Users className="w-4 h-4 text-teal-800 font-semibold shrink-0" />
                      <span>Contact: {selectedCompany.contact_details?.contact_person || selectedCompany.contact_details?.authorized_signatory || 'N/A'}</span>
                    </div>
                    <div className="flex items-center space-x-2">
                      <Phone className="w-4 h-4 text-teal-800 font-semibold shrink-0" />
                      <span>Phone: {selectedCompany.contact_details?.phone || selectedCompany.contact_details?.mobile || 'N/A'}</span>
                    </div>
                    <div className="flex items-center space-x-2">
                      <Mail className="w-4 h-4 text-teal-800 font-semibold shrink-0" />
                      <span>Email: {selectedCompany.contact_details?.email || 'N/A'}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <h4 className="font-semibold text-teal-800 font-semibold uppercase tracking-wider text-[11px] font-mono">Financial Standings (Audited)</h4>
                  <div className="bg-slate-100 border border-slate-200 p-3.5 rounded-xl border border-slate-200 space-y-2 font-mono">
                    <div className="flex justify-between border-b border-slate-200 pb-1">
                      <span className="text-slate-700 font-medium">3-Year Average Turnover:</span>
                      <span className="font-bold text-teal-800">{formatCompanyFinancialMetric(selectedCompany.average_turnover)}</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-200 pb-1">
                      <span className="text-slate-700 font-medium">Audited Net Worth:</span>
                      <span className="font-bold text-teal-800 font-bold">{formatCompanyFinancialMetric(selectedCompany.net_worth)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-700 font-medium">Bank Solvency Limit:</span>
                      <span className="font-bold text-amber-900 font-bold">{formatCompanyFinancialMetric(selectedCompany.solvency)}</span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <h4 className="font-semibold text-teal-800 font-semibold uppercase tracking-wider text-[11px] font-mono">Technical & Work Orders</h4>
                  <p className="bg-slate-100 border border-slate-200 p-3.5 rounded-xl border border-slate-200 leading-relaxed">
                    {selectedCompany.technical_experience || 'No technical experience record.'}
                  </p>
                </div>
              </div>
            </div>

            {/* Contractor Registrations & Licences Section */}
            <div className="space-y-3 pt-3 border-t border-slate-200">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <Award className="w-4 h-4 text-emerald-600" />
                  <h4 className="font-semibold text-slate-800 uppercase tracking-wider text-[11px] font-mono">
                    Contractor Registrations & Licences ({selectedCompany.registrations?.length || 0})
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenAddReg(selectedCompany)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center space-x-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Upload Certificate (File Required)</span>
                </button>
              </div>

              {(!selectedCompany.registrations || selectedCompany.registrations.length === 0) ? (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center space-x-3">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    No verified contractor registrations or licences uploaded. All registration criteria will show <strong>CANNOT BE CHECKED</strong> until valid certificate files are uploaded.
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {selectedCompany.registrations.map((reg, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                      <div className="flex items-center justify-between font-bold text-slate-900">
                        <span>{reg.department}</span>
                        <span className="px-2 py-0.5 rounded text-[10px] bg-emerald-100 text-emerald-800 font-mono font-bold">
                          {reg.class}
                        </span>
                      </div>
                      <div className="text-slate-600 text-[11px]">
                        No: <strong className="font-mono">{reg.number}</strong> | Validity: <strong>{reg.validity}</strong>
                      </div>
                      <div className="pt-1 flex items-center space-x-1 text-emerald-700 font-medium text-[11px]">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        <span className="truncate">File: {reg.file_name}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-200 flex justify-end">
              <button
                onClick={() => setSelectedCompany(null)}
                className="px-5 py-2.5 rounded-xl bg-cyan-500 text-white font-bold text-xs hover:brightness-110"
              >
                Close Profile
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Company Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <form onSubmit={handleSaveCompany} className="glass-card w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-3xl border border-slate-200 p-6 md:p-8 space-y-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <h3 className="text-lg font-bold text-slate-900">
                {formData.id ? 'Edit Master Company Profile' : 'Add New Master Company'}
              </h3>
              <button type="button" onClick={() => setIsModalOpen(false)} className="text-slate-700 font-medium hover:text-slate-900">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">Company Name *</label>
                <input
                  type="text"
                  required
                  value={formData.name || ''}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">Company Category / Type *</label>
                <select
                  value={formData.type || 'JV Partner'}
                  onChange={(e) => setFormData({ ...formData, type: e.target.value as any })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                >
                  <option value="Desire Energy">Desire Energy</option>
                  <option value="Primary Bidder">Primary Bidder</option>
                  <option value="JV Partner">JV Partner</option>
                  <option value="Competitor">Competitor</option>
                  <option value="Project Concessionaire / SPV">Project Concessionaire / SPV</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              <div className="md:col-span-2 space-y-1">
                <label className="text-slate-700 font-medium font-mono">Company Profile Summary</label>
                <textarea
                  rows={2}
                  value={formData.profile || ''}
                  onChange={(e) => setFormData({ ...formData, profile: e.target.value })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">Registered Address</label>
                <input
                  type="text"
                  value={formData.registered_address || ''}
                  onChange={(e) => setFormData({ ...formData, registered_address: e.target.value })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">Contact Person & Phone</label>
                <input
                  type="text"
                  value={formData.contact_details?.contact_person || ''}
                  onChange={(e) => setFormData({ ...formData, contact_details: { ...formData.contact_details, contact_person: e.target.value } })}
                  placeholder="e.g. Satish Goyal (9829147776)"
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">GSTIN Number</label>
                <input
                  type="text"
                  value={formData.gst_number || ''}
                  onChange={(e) => setFormData({ ...formData, gst_number: e.target.value })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">PAN Number</label>
                <input
                  type="text"
                  value={formData.pan_number || ''}
                  onChange={(e) => setFormData({ ...formData, pan_number: e.target.value })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">Average Annual Turnover (₹ Cr)</label>
                <input
                  type="number"
                  step="0.01"
                  value={formData.average_turnover || 0}
                  onChange={(e) => setFormData({ ...formData, average_turnover: parseFloat(e.target.value) || 0 })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500 font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">Audited Net Worth (₹ Cr)</label>
                <input
                  type="number"
                  step="0.01"
                  value={formData.net_worth || 0}
                  onChange={(e) => setFormData({ ...formData, net_worth: parseFloat(e.target.value) || 0 })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500 font-mono"
                />
              </div>

              <div className="md:col-span-2 space-y-1">
                <label className="text-slate-700 font-medium font-mono">Technical Experience & Key Projects</label>
                <textarea
                  rows={2}
                  value={formData.technical_experience || ''}
                  onChange={(e) => setFormData({ ...formData, technical_experience: e.target.value })}
                  className="w-full bg-slate-100 border border-slate-200 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-slate-200 flex items-center justify-end space-x-3">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-600 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-teal-500 text-white font-bold text-xs hover:brightness-110 flex items-center space-x-2"
              >
                {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>Save Company to Database</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Registration & Licence Form Modal - CANNOT BE SAVED WITHOUT UPLOADED FILE */}
      {isRegModalOpen && regTargetCompany && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-lg rounded-3xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Upload Contractor Registration / Licence
                </h3>
                <p className="text-xs text-slate-500">
                  Target: <strong>{regTargetCompany.name}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setIsRegModalOpen(false); setRegFile(null); setRegFileError(null); }}
                className="text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {regFileError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{regFileError}</span>
              </div>
            )}

            <form onSubmit={handleSaveRegistration} className="space-y-4 text-xs">
              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">1. Department / Authority *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Gujarat WRD, Public Works Department, PHED"
                  value={regDepartment}
                  onChange={(e) => setRegDepartment(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-slate-700 font-medium font-mono">2. Class / Category *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Class-AA, Class-A"
                    value={regClass}
                    onChange={(e) => setRegClass(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-slate-700 font-medium font-mono">3. Validity *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. 31/12/2027 or Active"
                    value={regValidity}
                    onChange={(e) => setRegValidity(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono">4. Certificate / Licence Number *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. SE/WRD/GNR/AA/2024/110"
                  value={regNumber}
                  onChange={(e) => setRegNumber(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                />
              </div>

              {/* Mandatory File Upload */}
              <div className="space-y-1">
                <label className="text-slate-700 font-medium font-mono flex items-center justify-between">
                  <span>5. Certificate Document File (MANDATORY) *</span>
                  <span className="text-rose-600 font-bold text-[10px]">Cannot be saved without file</span>
                </label>
                <label className={`flex flex-col items-center justify-center p-4 border-2 border-dashed rounded-xl cursor-pointer transition-all ${
                  regFile ? 'border-emerald-500 bg-emerald-50/50' : 'border-slate-300 hover:border-emerald-500 bg-slate-50'
                }`}>
                  <Upload className={`w-6 h-6 mb-1 ${regFile ? 'text-emerald-600' : 'text-slate-400'}`} />
                  <span className="text-xs font-medium text-slate-700 text-center">
                    {regFile ? (
                      <strong className="text-emerald-700 font-mono">{regFile.name} ({(regFile.size / 1024).toFixed(1)} KB)</strong>
                    ) : (
                      'Select PDF or Certificate Image to Upload'
                    )}
                  </span>
                  <input
                    type="file"
                    required
                    accept=".pdf,.png,.jpg,.jpeg"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        setRegFile(f);
                        setRegFileError(null);
                      }
                    }}
                  />
                </label>
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => { setIsRegModalOpen(false); setRegFile(null); setRegFileError(null); }}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!regFile || !regDepartment || !regClass || !regNumber || !regValidity}
                  className={`px-5 py-2 rounded-xl text-white font-bold text-xs flex items-center space-x-2 transition-all cursor-pointer ${
                    !regFile || !regDepartment || !regClass || !regNumber || !regValidity
                      ? 'bg-slate-400 opacity-60 cursor-not-allowed'
                      : 'bg-emerald-600 hover:bg-emerald-500 shadow-md shadow-emerald-900/20'
                  }`}
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>Save Registration with Document</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
