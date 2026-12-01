import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import Mail from 'lucide-react-native/icons/mail';
import Phone from 'lucide-react-native/icons/phone';
import TriangleAlert from 'lucide-react-native/icons/triangle-alert';
import User from 'lucide-react-native/icons/user';
import { updateStudentProfileSchema } from '@dorsu/shared-schemas';
import { updateStudentProfile } from '@dorsu/shared-services';
import { getSupabase } from '@/lib/supabase/client';
import { errorMessage } from '@/lib/errors';
import { ageFromBirthdate, formatBirthdateInput, formatContactInput } from '@/lib/student-format';
import {
  colors,
  fontFamily,
  fontSize,
  cardRadius,
  spacing,
  sizes,
  hitSlop,
  cardShadow,
} from '@/theme';
import { Button } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { Field } from '@/components/Field';

const GENDER_OPTIONS: { value: 'male' | 'female' | 'prefer_not_to_say'; label: string }[] = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
];

export default function EditProfile() {
  const [fullName, setFullName] = useState('');
  const [contactNo, setContactNo] = useState('');
  const [gender, setGender] = useState<'' | 'male' | 'female' | 'prefer_not_to_say'>('');
  const [birthdate, setBirthdate] = useState('');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const supabase = getSupabase();
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) {
          if (alive) router.replace('/login');
          return;
        }
        const [profileRes, studentRes] = await Promise.all([
          supabase.from('profiles').select('full_name, email').eq('id', user.id).maybeSingle(),
          supabase
            .from('students')
            .select('contact_no, gender, birthdate')
            .eq('profile_id', user.id)
            .maybeSingle(),
        ]);
        if (!alive) return;
        if (profileRes.error) throw profileRes.error;
        if (studentRes.error) throw studentRes.error;

        const p = profileRes.data as { full_name: string | null; email: string | null } | null;
        const s = studentRes.data as {
          contact_no: string | null;
          gender: 'male' | 'female' | 'prefer_not_to_say' | null;
          birthdate: string | null;
        } | null;

        setFullName(p?.full_name ?? '');
        setEmail(p?.email ?? user.email ?? '');
        setContactNo(s?.contact_no ?? '');
        setGender(s?.gender ?? '');
        setBirthdate(s?.birthdate ? s.birthdate.slice(0, 10) : '');
      } catch (e) {
        if (alive) setError(errorMessage(e, 'Could not load your details.'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const save = async () => {
    setError('');
    const parsed = updateStudentProfileSchema.safeParse({
      fullName: fullName.trim(),
      contactNo: contactNo.trim(),
      gender: gender === '' ? undefined : gender,
      birthdate: birthdate.trim(),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Please check your details.');
      return;
    }
    setSaving(true);
    try {
      const supabase = getSupabase();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        router.replace('/login');
        return;
      }
      await updateStudentProfile(supabase, user.id, parsed.data);
      router.back();
    } catch (e) {
      setError(errorMessage(e, 'Could not save your details. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  const age = ageFromBirthdate(birthdate);

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.header}>
              <Pressable
                onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/profile'))}
                hitSlop={hitSlop}
                accessibilityRole="button"
                accessibilityLabel="Go back"
                style={styles.backBtn}
              >
                <ChevronLeft size={18} color={colors.ink} />
              </Pressable>
              <View style={styles.flex}>
                <Text style={styles.eyebrow}>YOUR SPACE</Text>
                <Text style={styles.title}>Edit profile</Text>
              </View>
            </View>
            <Text style={styles.helper}>
              These details help the Guidance Office reach you and fill out referrals. Your school
              record (program, year level, college) stays read-only.
            </Text>

            {loading ? (
              <View style={styles.loading}>
                <ActivityIndicator color={colors.blue} />
              </View>
            ) : (
              <View style={styles.card}>
                <Field
                  label="Full name"
                  value={fullName}
                  onChangeText={setFullName}
                  autoCapitalize="words"
                  autoComplete="name"
                  textContentType="name"
                  icon={<User size={sizes.tabIcon} color={colors.muted} />}
                />
                <Field
                  label="University email"
                  value={email}
                  editable={false}
                  icon={<Mail size={sizes.tabIcon} color={colors.muted} />}
                />
                <View>
                  <Field
                    label="Contact number"
                    placeholder="09171234567"
                    value={contactNo}
                    onChangeText={(text) => setContactNo(formatContactInput(text))}
                    keyboardType="phone-pad"
                    maxLength={13}
                    autoComplete="tel"
                    textContentType="telephoneNumber"
                    icon={<Phone size={sizes.tabIcon} color={colors.muted} />}
                  />
                  <Text style={styles.hint}>A mobile number the Guidance Office can reach.</Text>
                </View>
                <View>
                  <Text style={styles.label}>Gender</Text>
                  <View style={styles.chipRow}>
                    {GENDER_OPTIONS.map((g) => (
                      <Chip
                        key={g.value}
                        label={g.label}
                        selected={gender === g.value}
                        onPress={() => setGender(g.value)}
                      />
                    ))}
                  </View>
                </View>
                <View>
                  <Field
                    label="Birthdate"
                    placeholder="YYYY-MM-DD"
                    value={birthdate}
                    onChangeText={(text) => setBirthdate(formatBirthdateInput(text))}
                    keyboardType="numbers-and-punctuation"
                    maxLength={10}
                  />
                  <Text style={styles.hint}>
                    {age !== null ? `Age: ${age} · ` : ''}
                    Age is calculated from your birthdate.
                  </Text>
                </View>

                {error !== '' ? (
                  <View style={styles.errorBanner}>
                    <TriangleAlert size={sizes.tabIcon} color={colors.danger} />
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}

                <Button
                  label={saving ? 'Saving…' : 'Save changes'}
                  onPress={() => void save()}
                  disabled={saving}
                  style={styles.save}
                />
              </View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.white },
  safe: { flex: 1, backgroundColor: colors.white },
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.md },

  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  backBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.chip,
  },
  eyebrow: {
    fontFamily: fontFamily.bold,
    fontSize: fontSize.xxs,
    color: colors.blue,
    letterSpacing: 1.6,
  },
  title: { fontFamily: fontFamily.bold, fontSize: fontSize.xl, color: colors.ink },
  helper: { fontFamily: fontFamily.regular, fontSize: fontSize.md, lineHeight: 19, color: colors.muted },

  loading: { paddingVertical: spacing.xl, alignItems: 'center' },
  card: {
    backgroundColor: colors.surface,
    borderRadius: cardRadius,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.md,
    ...cardShadow,
  },
  label: {
    fontFamily: fontFamily.bold,
    fontSize: fontSize.xs,
    color: colors.ink,
    marginBottom: spacing.xs,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  hint: {
    marginTop: spacing.xs,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.xs,
    color: colors.muted,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: 12,
    backgroundColor: colors.dangerSoft,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  errorText: { flex: 1, fontFamily: fontFamily.regular, fontSize: fontSize.sm, color: colors.danger },
  save: { marginTop: spacing.xs },
});
